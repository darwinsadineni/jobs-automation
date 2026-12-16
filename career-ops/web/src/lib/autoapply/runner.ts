/**
 * runner.ts: the server-side auto-apply work queue (local fork addition).
 *
 * Every browser job (Fill now, Fill all, Submit) goes through ONE queue in the
 * web server process, so clicking another job while one is running queues it
 * instead of failing with "busy", and work continues when the candidate
 * navigates away or closes the tab.
 *
 * Auto-submit (the candidate's explicit choice; on by default, toggle on the
 * Auto-apply page, stored in data/autoapply/settings.json): after a fill, if
 * nothing needs a person (captcha, login wall, missing
 * required cover letter, a blocked page), the job is submitted straight away.
 * submitJob still re-checks every field with the AI, retries only while the
 * form visibly refused it, and never re-clicks after an uncertain submit.
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir, readDraft, readQueue, updateJob } from "./store.mjs";
import { draftJob, type Draft, type DraftField } from "./draft";
import { submitJob, enterCode } from "./submit";
import { codeMailboxReady, waitForCode } from "./email";
import { readAutopilot } from "./autopilot";
import { agentApply } from "./agent-apply";
import { experienceGate } from "./experience-gate";
import { workdayApply } from "./workday";
import { liveStep } from "./live";
import { evaluateJob } from "./evaluate";
import { readMatch } from "./matcher";

export type TaskKind = "evaluate" | "fill" | "submit";
type Task = { id: string; kind: TaskKind };
type Runner = {
  running: boolean;
  stopRequested: boolean;
  done: number;
  total: number;
  startedAt: string | null;
  nextAt: number | null;
  tasks: Task[];
  current: Task | null;
};

declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyRunner: Runner | undefined;
  // eslint-disable-next-line no-var
  var __coAutoapplyBusy: string | null | undefined;
}
const R: Runner = (globalThis.__coAutoapplyRunner ??= { running: false, stopRequested: false, done: 0, total: 0, startedAt: null, nextAt: null, tasks: [], current: null });
R.tasks ??= [];
R.current ??= null;

// ── settings ────────────────────────────────────────────────────────────────
type Settings = { autoSubmit: boolean; minScore: number; orchestrator: "claude" | "classic"; maxYears: number; humanCheck: "skip" | "wait" };
export const MIN_SCORES = [0, 2.5, 3, 3.5, 4];
const settingsFile = () => path.join(autoapplyDir(careerOpsRoot()), "settings.json");
export function readSettings(): Settings {
  try {
    return { autoSubmit: true, minScore: 3, orchestrator: "claude", maxYears: 7, humanCheck: "skip", ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")) };
  } catch {
    return { autoSubmit: true, minScore: 3, orchestrator: "claude", maxYears: 7, humanCheck: "skip" };
  }
}
export function writeSettings(patch: Partial<Settings>): Settings {
  const next = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 1));
  return next;
}

// ── queue ───────────────────────────────────────────────────────────────────
export function runnerState() {
  return {
    running: R.running,
    stopRequested: R.stopRequested,
    done: R.done,
    total: R.total,
    startedAt: R.startedAt,
    nextAt: R.nextAt,
    current: R.current,
    queued: R.tasks.map((t, i) => ({ ...t, position: i + 1 })),
    autoSubmit: readSettings().autoSubmit,
    minScore: readSettings().minScore,
    orchestrator: readSettings().orchestrator,
    maxYears: readSettings().maxYears,
    humanCheck: readSettings().humanCheck,
  };
}

/** Add a job to the queue. Returns its position (0 = running now). */
export function enqueueTask(id: string, kind: TaskKind): { position: number; already?: boolean } {
  if (R.current?.id === id) return { position: 0, already: true };
  const at = R.tasks.findIndex((t) => t.id === id);
  if (at >= 0) {
    if (kind === "submit") R.tasks[at].kind = "submit"; // a confirm upgrades a queued fill
    return { position: at + 1, already: true };
  }
  R.tasks.push({ id, kind });
  R.total++;
  if (!R.running) void loop();
  return { position: R.tasks.length };
}

const pendingJobs = () => readQueue(careerOpsRoot()).filter((j: { status: string; ats: string }) => j.status === "pending");

/** Fill all: queue every pending job (skipping ones already queued). */
export function startRunAll(): { started: boolean; added: number; reason?: string } {
  let added = 0;
  for (const j of pendingJobs()) if (!enqueueTask(j.id, "fill").already) added++;
  resumeQueue();
  if (!added && !R.running) return { started: false, added, reason: "nothing pending" };
  liveStep(`Fill all: ${added} job(s) added to the queue.`);
  return { started: true, added };
}

/** Clear everything still waiting; the job in progress finishes. */
export function stopRunAll() {
  const dropped = R.tasks.length;
  R.tasks = [];
  if (R.running) {
    R.stopRequested = true;
    liveStep(`Stop requested: ${dropped} queued job(s) removed; finishing the current one.`);
  }
}

export function dequeueTask(id: string): boolean {
  const n = R.tasks.length;
  R.tasks = R.tasks.filter((t) => t.id !== id);
  return R.tasks.length < n;
}

/** Things only a person can sort out; anything else submitJob fixes itself. */
export function autoSubmitBlockers(draft: Draft | null): string[] {
  if (!draft) return ["no draft"];
  const out: string[] = [];
  // "captcha-present" is not here: submitting pauses for the candidate to tick it in the Live view.
  const hard = new Set(["bot-challenge", "bot-block", "login-wall", "auth-required", "no-form", "expired", "not-found", "listing-page", "navigated", "cover"]);
  for (const i of draft.issues || []) if (i.level === "block" || hard.has(i.code)) out.push(i.message);
  if (!draft.resume?.upload || !fs.existsSync(draft.resume.upload)) out.push("resume file missing");
  const coverRequired = (draft.fields as DraftField[]).some((f) => f.type === "file" && f.required && /cover/i.test(`${f.label} ${(f as { nativeId?: string }).nativeId ?? ""}`));
  if (coverRequired && !String(draft.coverLetter || "").trim()) out.push("required cover letter is empty");
  return out;
}

/** Submit; if the employer emails a one-time code, read it from the connected mailbox and enter it. */
async function submitAndVerify(id: string, company: string) {
  // Workday: its own applier signs in again, refills what's missing and submits.
  if (readQueue(careerOpsRoot()).find((j: { id: string; ats: string }) => j.id === id)?.ats === "workday") return workdayApply(id, { autoSubmit: true });
  const startedAt = Date.now();
  const r = await submitJob(id);
  if (r.status !== "needs_code") return r;
  if (!codeMailboxReady()) {
    liveStep(`${company}: waiting for the emailed code. Sign in to your email on the Email tab so this happens automatically.`);
    return r;
  }
  liveStep(`${company}: checking your email for the verification code…`);
  const code = await waitForCode(startedAt, company, 4 * 60_000);
  if (!code) {
    liveStep(`${company}: no code arrived in 4 minutes; paste it on the card when it does.`);
    return r;
  }
  liveStep(`${company}: code found in your email; entering it.`);
  return enterCode(id, code);
}

async function runTask(t: Task) {
  const root = careerOpsRoot();
  if (t.kind === "evaluate") {
    const job = readQueue(root).find((j: { id: string }) => j.id === t.id);
    if (!job) return;
    const tooSenior = await experienceGate(job, readSettings().maxYears);
    if (tooSenior) {
      updateJob(root, t.id, { status: "skipped", error: tooSenior.slice(0, 500) });
      liveStep(`${job.company}: ${tooSenior.slice(0, 160)}`);
      return;
    }
    const ev = await evaluateJob({ id: job.id, url: job.url, company: job.company, title: job.title, location: job.location || "", postedAt: readMatch(job.id)?.postedAt });
    updateJob(root, t.id, { score: ev.score, verdict: ev.verdict, resume: ev.resume });
    const min = readSettings().minScore;
    if (ev.score < min) {
      updateJob(root, t.id, { status: "skipped", error: `Evaluated ${ev.score}/5 (${ev.verdict}): below your minimum ${min}/5. ${ev.summary}`.slice(0, 500) });
      liveStep(`${job.company}: ${ev.score}/5 is below your minimum ${min}; not applying.`);
      return;
    }
    if (!readAutopilot().autoApply) {
      liveStep(`${job.company}: ${ev.score}/5 (${ev.verdict}). Waiting in Jobs for evaluation for you to apply.`);
      return;
    }
    // Fill (and submit) next, before anything else waiting.
    R.tasks.unshift({ id: t.id, kind: "fill" });
    R.total++;
    return;
  }
  if (t.kind === "fill") {
    // More years required than the candidate's limit: not applied to.
    const fj = readQueue(root).find((j: { id: string }) => j.id === t.id);
    const tooSenior = fj ? await experienceGate(fj, readSettings().maxYears) : null;
    if (fj && tooSenior) {
      updateJob(root, t.id, { status: "skipped", error: tooSenior.slice(0, 500) });
      liveStep(`${fj.company}: ${tooSenior.slice(0, 160)}`);
      return;
    }
    // Claude orchestrates the whole application (agent-apply.ts); "classic" keeps the scripted flow.
    if (readSettings().orchestrator === "claude") {
      await agentApply(t.id, { autoSubmit: readSettings().autoSubmit });
      return;
    }
    // Workday: its own end-to-end applier (account, verification, steps, submit).
    const wj = readQueue(root).find((j: { id: string; ats: string }) => j.id === t.id);
    if (wj?.ats === "workday") {
      await workdayApply(t.id, { autoSubmit: readSettings().autoSubmit });
      return;
    }
    await draftJob(t.id);
    if (globalThis.__coAiDown) return;
    const job = readQueue(root).find((j: { id: string }) => j.id === t.id);
    if (job?.status !== "needs_review" || !readSettings().autoSubmit) return;
    const blockers = autoSubmitBlockers(readDraft(root, t.id));
    if (blockers.length) {
      liveStep(`${job.company}: left for your review: ${blockers.join("; ").slice(0, 200)}`);
      return;
    }
    liveStep(`${job.company}: everything is filled; submitting automatically.`);
    updateJob(root, t.id, { status: "confirmed", confirmedAt: new Date().toISOString(), autoSubmitted: true });
    await submitAndVerify(t.id, job.company);
    return;
  }
  const job = readQueue(root).find((j: { id: string }) => j.id === t.id);
  if (!job) return;
  if (!["needs_review", "failed", "confirmed"].includes(job.status) || /clicked submit/.test(job.error || "")) {
    liveStep(`${job.company}: not submitted (status ${job.status}).`);
    return;
  }
  if (job.status !== "confirmed") updateJob(root, t.id, { status: "confirmed", confirmedAt: new Date().toISOString() });
  await submitAndVerify(t.id, job.company);
}

async function loop() {
  if (R.running) return;
  Object.assign(R, { running: true, stopRequested: false, done: 0, startedAt: new Date().toISOString(), nextAt: null });
  globalThis.__coAiDown = null;
  let lastKind: TaskKind | null = null;
  try {
    while (R.tasks.length && !R.stopRequested) {
      // Space consecutive employers out a little (fills only).
      if (lastKind && lastKind !== "evaluate" && R.tasks[0].kind === "fill") {
        const gap = 10_000 + Math.random() * 10_000;
        R.nextAt = Date.now() + gap;
        liveStep(`Next job in ${Math.round(gap / 1000)}s… (${R.tasks.length} in queue)`);
        await new Promise((r) => setTimeout(r, gap));
        R.nextAt = null;
        if (R.stopRequested || !R.tasks.length) break;
      }
      // Something outside the queue (verification-code entry) may hold the browser.
      while (globalThis.__coAutoapplyBusy && !R.stopRequested) await new Promise((r) => setTimeout(r, 2000));
      const t = R.tasks.shift()!;
      R.current = t;
      globalThis.__coAutoapplyBusy = t.kind === "submit" ? "submitting" : t.kind === "evaluate" ? "evaluating" : "drafting";
      try {
        await runTask(t);
      } catch (e) {
        liveStep(`Job stopped on an error: ${(e as Error).message.slice(0, 160)}`);
      } finally {
        globalThis.__coAutoapplyBusy = null;
        R.current = null;
        R.done++;
        lastKind = t.kind;
      }
      if (globalThis.__coAiDown) {
        liveStep(`Queue paused: ${globalThis.__coAiDown.slice(0, 160)}. ${R.tasks.length} job(s) kept; press Fill all to resume.`);
        break;
      }
    }
  } finally {
    if (!globalThis.__coAiDown) {
      liveStep(R.stopRequested ? `Queue stopped after ${R.done} job(s).` : `Queue finished: ${R.done} job(s).`);
      if (R.stopRequested) R.tasks = [];
    }
    Object.assign(R, { running: false, stopRequested: false, nextAt: null, done: 0, total: R.tasks.length });
  }
}

/** Resume a paused queue (after an AI outage). */
export function resumeQueue() {
  if (!R.running && R.tasks.length) void loop();
}
