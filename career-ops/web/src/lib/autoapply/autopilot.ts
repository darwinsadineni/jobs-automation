/**
 * autopilot.ts: the whole auto-apply flow as one pipeline (local fork addition).
 *
 *   1. SCAN    the job boards (every active scheduled scan) for postings from
 *              the last 24 hours / 3 days / 7 days / 2 weeks;
 *   2. RATE    each new posting's job description against every resume in
 *              ../resumes and pick the best one (matcher.ts: score, skills, pay);
 *   3. PICK    the rated jobs wait in the Job Scanner list; the candidate sends
 *              some to evaluation (AI score) and rejects the rest (never shown again);
 *      APPLY   evaluated jobs at or above the minimum score are filled and
 *              submitted when autoApply is on (runner.ts → draft.ts → submit.ts);
 *   4. TRACK   submit.ts records each sent application in data/applications.md.
 *
 * Runs on demand ("Run now") and on a timer (every N hours, default 6) while
 * the web server is running. Settings and the last run's result live in
 * data/autoapply/autopilot.json.
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";
import { matchOne, newPostings, readMatch } from "./matcher";
import { writeSettings } from "./runner";
import { runScans } from "./scans";
import { liveStep } from "./live";
import { emailStatus } from "./email";
import { importLinkedInAlerts, linkedInState } from "./linkedin-alerts";

// Continuous search (Tsenta-style): every company in every job-board directory
// (~49,000) is split into SLICES stable slices of ~2,000. Each run reads the
// next slice whole, then rates what it found; runs follow each other a couple
// of minutes apart, so every company is checked once per pass (~6 hours) and
// new postings reach the Job Scanner list a slice at a time.
export const SLICES = 24;
const CONTINUOUS_GAP_MS = 2 * 60_000;
export type Sweep = { next: number; n: number; passStartedAt: string | null; lastPassAt: string | null; passFound: number; lastPassFound: number | null };
const NEW_SWEEP = (): Sweep => ({ next: 0, n: SLICES, passStartedAt: null, lastPassAt: null, passFound: 0, lastPassFound: null });

export type AutopilotSettings = {
  enabled: boolean; // run on the timer
  continuous: boolean; // rolling sweep of every company, slice after slice (else: a random sample every N hours)
  sweep: Sweep;
  sinceDays: 1 | 3 | 7 | 14;
  everyHours: number;
  minMatch: number; // 0 = apply to every scanned job
  autoApply: boolean; // apply right after a job is evaluated (score >= minimum); off = wait in "Jobs for evaluation"
  lastRunAt: string | null;
  nextRunAt: string | null;
};
export type AutopilotRun = {
  startedAt: string;
  finishedAt: string | null;
  stage: "scanning" | "rating" | "applying" | "done" | "error";
  scanned: number;
  rated: number;
  queued: number;
  belowMin: number;
  manual: number; // Workday: apply by hand
  error: string | null;
};

type State = { running: boolean; run: AutopilotRun | null };
declare global {
  // eslint-disable-next-line no-var
  var __coAutopilot: State | undefined;
  // eslint-disable-next-line no-var
  var __coAutopilotTimer: ReturnType<typeof setInterval> | undefined;
}
const S: State = (globalThis.__coAutopilot ??= { running: false, run: null });

const file = () => path.join(autoapplyDir(careerOpsRoot()), "autopilot.json");
const DEFAULTS: AutopilotSettings = { enabled: true, continuous: true, sweep: NEW_SWEEP(), sinceDays: 1, everyHours: 6, minMatch: 0, autoApply: true, lastRunAt: null, nextRunAt: null };

export function readAutopilot(): AutopilotSettings & { lastRun: AutopilotRun | null } {
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8"));
    return { ...DEFAULTS, lastRun: null, ...j };
  } catch {
    return { ...DEFAULTS, lastRun: null };
  }
}
function save(patch: Partial<AutopilotSettings> & { lastRun?: AutopilotRun | null }) {
  const next = { ...readAutopilot(), ...patch };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 1));
  return next;
}

const gapMs = (c: { continuous: boolean; everyHours: number }) => (c.continuous ? CONTINUOUS_GAP_MS : c.everyHours * 3_600_000);

export function updateAutopilot(patch: Partial<Pick<AutopilotSettings, "enabled" | "continuous" | "sinceDays" | "everyHours" | "minMatch" | "autoApply">>) {
  const cur = readAutopilot();
  const p: Partial<AutopilotSettings> = {};
  if (typeof patch.enabled === "boolean") p.enabled = patch.enabled;
  if (typeof patch.autoApply === "boolean") p.autoApply = patch.autoApply;
  if (typeof patch.continuous === "boolean") p.continuous = patch.continuous;
  if ([1, 3, 7, 14].includes(Number(patch.sinceDays))) p.sinceDays = Number(patch.sinceDays) as AutopilotSettings["sinceDays"];
  if (Number(patch.everyHours) >= 1 && Number(patch.everyHours) <= 48) p.everyHours = Math.round(Number(patch.everyHours));
  if (Number(patch.minMatch) >= 0 && Number(patch.minMatch) <= 100) p.minMatch = Math.round(Number(patch.minMatch));
  const merged = { ...cur, ...p };
  // (Re)schedule from the last run, or from now when there was none.
  if (merged.enabled) {
    const base = merged.lastRunAt ? Date.parse(merged.lastRunAt) : Date.now();
    p.nextRunAt = new Date(Math.max(base + gapMs(merged), Date.now() + 60_000)).toISOString();
  } else p.nextRunAt = null;
  return save(p);
}

export function autopilotState() {
  return { ...readAutopilot(), running: S.running, run: S.run };
}

/** One full pass: scan → rate → apply (→ tracker on submit). */
export async function runAutopilot(trigger: "manual" | "timer" = "manual"): Promise<AutopilotRun | null> {
  if (S.running) return null;
  const cfg = readAutopilot();
  const run: AutopilotRun = { startedAt: new Date().toISOString(), finishedAt: null, stage: "scanning", scanned: 0, rated: 0, queued: 0, belowMin: 0, manual: 0, error: null };
  S.running = true;
  S.run = run;
  try {
    // Applying without stopping for review is the point of this flow.
    writeSettings({ autoSubmit: true });

    // 1. SCAN
    liveStep(`Autopilot (${trigger}): scanning job boards for postings from the last ${cfg.sinceDays} day(s)…`);
    const sweep = { ...NEW_SWEEP(), ...cfg.sweep };
    if (sweep.n !== SLICES || sweep.next >= SLICES) Object.assign(sweep, NEW_SWEEP());
    const slice = cfg.continuous ? `${sweep.next}/${sweep.n}` : undefined;
    if (slice) liveStep(`Continuous search: slice ${sweep.next + 1} of ${sweep.n} (~${Math.round(49_000 / sweep.n).toLocaleString()} companies)…`);
    const scan = await runScans(cfg.sinceDays, slice);
    if (scan.stopped) {
      // Stop button: no rating, no next slice until scanning is turned back on.
      save({ enabled: false, nextRunAt: null });
      throw new Error(`stopped by you. ${scan.kept ?? 0} job(s) it had found are in the list below. Automatic scanning is off; tick it or press Scan now to continue`);
    }
    if (!scan.ok && scan.reason) throw new Error(scan.reason);
    if (scan.errors.length) liveStep(`Scan warnings: ${scan.errors.join("; ").slice(0, 200)}`);

    // LinkedIn job-alert emails (when a mailbox is connected): their jobs join the list too.
    // (Continuous search: at most once an hour.)
    const liLast = linkedInState().lastCheckAt;
    if (emailStatus().connected && (!cfg.continuous || !liLast || Date.now() - Date.parse(liLast) > 3_600_000)) {
      try {
        await importLinkedInAlerts(cfg.sinceDays);
      } catch (e) {
        liveStep(`LinkedIn alerts: ${(e as Error).message.slice(0, 120)}`);
      }
    }

    // Everything new in the inbox inside the window (also what timed OS scans added).
    const cutoff = new Date(Date.now() - cfg.sinceDays * 86_400_000).toISOString().slice(0, 10);
    const fresh = newPostings().filter((p) => p.postedAt && p.postedAt >= cutoff);
    run.scanned = fresh.length;

    // 2. RATE (a few at a time; HTTP + page reads)
    run.stage = "rating";
    liveStep(`Autopilot: rating ${fresh.length} new job(s) against your resumes…`);
    const todo = [...fresh];
    const worker = async () => {
      for (let p = todo.shift(); p; p = todo.shift()) {
        try {
          const prev = readMatch(p.id);
          if (!prev || prev.jd.length < 400) await matchOne(p);
          run.rated++;
        } catch (e) {
          liveStep(`Could not rate ${p.company}: ${(e as Error).message.slice(0, 120)}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    // 3. The rated jobs wait in the Job Scanner list: the candidate picks which
    //    go to evaluation (evaluated jobs then apply when autoApply is on).
    run.stage = "done";
    liveStep(`Scanner: ${run.scanned} new · ${run.rated} rated. They are in the Job Scanner list.`);
    if (slice) {
      // Next slice; a full pass ends when the last slice is done.
      if (sweep.next === 0) Object.assign(sweep, { passStartedAt: run.startedAt, passFound: 0 });
      sweep.passFound += run.scanned;
      sweep.next++;
      if (sweep.next >= sweep.n) Object.assign(sweep, { next: 0, lastPassAt: new Date().toISOString(), lastPassFound: sweep.passFound });
      save({ sweep });
    }
  } catch (e) {
    run.stage = "error";
    run.error = (e as Error).message.slice(0, 300);
    liveStep(`Autopilot stopped: ${run.error}`);
  } finally {
    run.finishedAt = new Date().toISOString();
    S.running = false;
    const c = readAutopilot();
    save({ lastRunAt: run.startedAt, lastRun: run, nextRunAt: c.enabled ? new Date(Date.now() + gapMs(c)).toISOString() : null });
  }
  return run;
}

/** Timer: check once a minute whether the next run is due (web server process). */
export function ensureAutopilotTimer() {
  if (globalThis.__coAutopilotTimer) return;
  globalThis.__coAutopilotTimer = setInterval(() => {
    try {
      const c = readAutopilot();
      if (!c.enabled || S.running) return;
      if (!c.nextRunAt) {
        updateAutopilot({});
        return;
      }
      if (Date.now() >= Date.parse(c.nextRunAt)) void runAutopilot("timer");
    } catch {
      /* try again next minute */
    }
  }, 60_000);
}
