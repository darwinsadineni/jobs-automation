/**
 * linkedin-alerts.ts: LinkedIn jobs from LinkedIn's job-alert EMAILS
 * (local fork addition). Never signs in to LinkedIn and never searches it:
 *
 *   alert email (connected mailbox, or pasted) → LinkedIn job ids
 *   → each job's PUBLIC (signed-out) page, read once → the employer's own
 *     apply link (Greenhouse / Lever / Workday / careers site)
 *   → data/pipeline.md → the Job Scanner list (rate → evaluate → apply).
 *
 * Easy Apply jobs (no employer link) and pages LinkedIn hides behind its
 * sign-in wall are listed for the candidate instead of guessed at.
 * State: data/autoapply/linkedin.json (last check, seen ids, unresolved jobs).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { assertSafeApplyUrl } from "@/lib/apply/url-guard.mjs";
import { autoapplyDir, jobId, readQueue } from "./store.mjs";
import { emailStatus, linkedInAlertEmails } from "./email";
import { parseLinkedInJobPage } from "./linkedin-public.mjs";
import { liveStep } from "./live";

export type Unresolved = { id: string; url: string; title: string; company: string; reason: string; at: string };
type State = { lastCheckAt: string | null; seen: string[]; unresolved: Unresolved[]; lastResult: ImportResult | null; pending?: { id: string; text: string }[]; reads?: { day: string; n: number }; pausedUntil?: string | null };
export type ImportResult = { at: string; emails: number; found: number; added: number; already: number; unresolved: number; message: string };

declare global {
  // eslint-disable-next-line no-var
  var __coLinkedInBusy: boolean | undefined;
}

const stateFile = () => path.join(autoapplyDir(careerOpsRoot()), "linkedin.json");
function readState(): State {
  try {
    return { lastCheckAt: null, seen: [], unresolved: [], lastResult: null, ...JSON.parse(fs.readFileSync(stateFile(), "utf8")) };
  } catch {
    return { lastCheckAt: null, seen: [], unresolved: [], lastResult: null };
  }
}
function writeState(s: State) {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  s.seen = s.seen.slice(-5000);
  s.unresolved = s.unresolved.slice(-200);
  fs.writeFileSync(stateFile(), JSON.stringify(s, null, 1));
}

export function linkedInState() {
  const s = readState();
  return { lastCheckAt: s.lastCheckAt, unresolved: s.unresolved.slice().reverse(), lastResult: s.lastResult, mailbox: emailStatus(), busy: !!globalThis.__coLinkedInBusy };
}

export function dismissUnresolved(ids: string[]) {
  const s = readState();
  const drop = new Set(ids);
  s.unresolved = s.unresolved.filter((u) => !drop.has(u.id));
  writeState(s);
}

async function importer() {
  const file = path.join(resolveCodeRoot(process.cwd(), process.env), "lib", "linkedin-import.mjs");
  return import(/* webpackIgnore: true */ pathToFileURL(file).href) as Promise<{
    linkedInJobsFromText: (t: string) => { id: string; url: string }[];
    linkedInOffers: (jobs: { id: string; url: string }[], text?: string) => { url: string; company: string; title: string; location: string }[];
  }>;
}

// Polite use of LinkedIn's public pages: a few seconds apart, a daily cap, and a
// pause when LinkedIn says "too many requests". Jobs not read yet wait for the
// next check instead of being dropped.
const DAILY_READS = 60;
const PAUSE_MS = 6 * 3_600_000;
const slowDown = (msg: string) => Object.assign(new Error(msg), { slowDown: true });

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** One signed-out read of the job's public page → the employer's apply link. */
async function resolveJob(id: string) {
  const url = `https://www.linkedin.com/jobs/view/${id}`;
  await assertSafeApplyUrl(url);
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (res.status === 429 || res.status === 999) throw slowDown(`LinkedIn asked to slow down (${res.status})`);
  if (res.status === 404 || res.status === 410) return { gone: true as const };
  if (!res.ok) return { error: `LinkedIn answered ${res.status}` };
  return parseLinkedInJobPage(await res.text());
}

/** Jobs already known anywhere (pipeline, queue) by employer URL. */
function knownUrls(): Set<string> {
  const root = careerOpsRoot();
  const ids = new Set<string>(readQueue(root).map((j: { id: string }) => j.id));
  try {
    for (const m of fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8").matchAll(/^- \[[ x!]\] (https?:\/\/\S+)/gim)) ids.add(jobId(m[1]));
  } catch {
    /* no pipeline yet */
  }
  return ids;
}

function appendPipeline(offers: { url: string; company: string; title: string; location: string; postedAt?: string; source: string }[]) {
  if (!offers.length) return;
  const script = path.join(resolveCodeRoot(process.cwd(), process.env), "web", "scripts", "pipeline-add.mjs");
  execFileSync(process.execPath, [script], { input: JSON.stringify(offers), cwd: resolveCodeRoot(process.cwd(), process.env), env: process.env, timeout: 60_000, windowsHide: true, encoding: "utf8" });
}

/** Import every LinkedIn job in `texts` (alert email bodies or a paste). */
async function importTexts(texts: string[], emails: number): Promise<ImportResult> {
  const { linkedInJobsFromText, linkedInOffers } = await importer();
  const s = readState();
  const seen = new Set(s.seen);
  const known = knownUrls();
  const offers: { url: string; company: string; title: string; location: string; postedAt?: string; source: string }[] = [];
  let found = 0;
  let already = 0;
  let unresolved = 0;
  let waiting = 0;
  let stopped = "";
  const today = new Date().toISOString().slice(0, 10);
  if (!s.reads || s.reads.day !== today) s.reads = { day: today, n: 0 };
  const paused = s.pausedUntil && Date.parse(s.pausedUntil) > Date.now();
  // Jobs left over from an earlier check go first, then the new ones.
  const work: { id: string; text: string }[] = [...(s.pending ?? [])];
  const queued = new Set(work.map((w) => w.id));
  for (const text of texts) {
    for (const j of linkedInJobsFromText(text)) {
      found++;
      if (seen.has(j.id) || queued.has(j.id)) {
        already++;
        continue;
      }
      queued.add(j.id);
      work.push({ id: j.id, text: text.slice(0, 200_000) });
    }
  }
  const left: { id: string; text: string }[] = [];
  for (const w of work) {
    if (stopped || paused || s.reads.n >= DAILY_READS) {
      left.push(w);
      continue;
    }
    {
      const jobs = linkedInJobsFromText(w.text);
      const fromMail = linkedInOffers(jobs, w.text);
      const i = Math.max(0, jobs.findIndex((x) => x.id === w.id));
      const j = jobs[i] ?? { id: w.id, url: `https://www.linkedin.com/jobs/view/${w.id}` };
      const hint = fromMail[i] ?? { title: "", company: "", location: "" };
      let r: Awaited<ReturnType<typeof resolveJob>>;
      try {
        s.reads.n++;
        r = await resolveJob(j.id);
      } catch (e) {
        if ((e as { slowDown?: boolean }).slowDown) {
          stopped = (e as Error).message;
          s.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
          left.push(w);
          continue;
        }
        r = { error: (e as Error).message.slice(0, 80) };
      }
      seen.add(j.id);
      await new Promise((res) => setTimeout(res, 3000 + Math.floor(Math.random() * 2000))); // a few seconds between pages
      if ("gone" in r) continue;
      const title = ("title" in r && r.title) || hint.title || "LinkedIn job";
      const company = ("company" in r && r.company) || hint.company || "";
      if ("error" in r || !r.applyUrl) {
        const reason = "error" in r ? r.error : r.easyApply ? "Easy Apply on LinkedIn (no employer page to apply on)" : r.loginWall ? "LinkedIn hides this job without signing in" : "No employer apply link on the job page";
        s.unresolved.push({ id: j.id, url: j.url, title, company, reason: String(reason), at: new Date().toISOString() });
        unresolved++;
        continue;
      }
      if (known.has(jobId(r.applyUrl))) {
        already++;
        continue;
      }
      known.add(jobId(r.applyUrl));
      offers.push({ url: r.applyUrl, company, title, location: r.location || hint.location || "", postedAt: r.postedAt || new Date().toISOString().slice(0, 10), source: "linkedin-alert" });
    }
  }
  appendPipeline(offers);
  s.seen = [...seen];
  s.pending = left.slice(0, 500);
  waiting = s.pending.length;
  const result: ImportResult = {
    at: new Date().toISOString(),
    emails,
    found,
    added: offers.length,
    already,
    unresolved,
    message: `${offers.length} new LinkedIn job(s) added to the Job Scanner${unresolved ? ` · ${unresolved} need you (Easy Apply / hidden)` : ""}${already ? ` · ${already} already seen` : ""}${waiting ? ` · ${waiting} waiting for the next check (${stopped ? "LinkedIn asked to slow down; paused 6 h" : paused ? "paused after LinkedIn asked to slow down" : `daily limit of ${DAILY_READS} LinkedIn pages`})` : ""}.`,
  };
  s.lastResult = result;
  writeState(s);
  return result;
}

/** Read new LinkedIn alert emails from the connected mailbox and import them. */
export async function importLinkedInAlerts(sinceDays = 7): Promise<ImportResult> {
  if (globalThis.__coLinkedInBusy) throw new Error("A LinkedIn import is already running.");
  if (!emailStatus().connected) throw new Error("Connect your mailbox with an app password on the Email login tab first; LinkedIn alerts are read from there.");
  globalThis.__coLinkedInBusy = true;
  try {
    const s = readState();
    const since = s.lastCheckAt ? Math.min(Date.parse(s.lastCheckAt), Date.now() - 86_400_000) : Date.now() - sinceDays * 86_400_000;
    liveStep("LinkedIn: reading job-alert emails…");
    const mails = await linkedInAlertEmails(since);
    const r = await importTexts(mails.map((m) => `${m.subject}\n${m.html || m.text}`), mails.length);
    const st = readState();
    st.lastCheckAt = new Date().toISOString();
    writeState(st);
    liveStep(`LinkedIn: ${r.message}`);
    return r;
  } finally {
    globalThis.__coLinkedInBusy = false;
  }
}

/** Import from a pasted alert email (or any text with LinkedIn job links). */
export async function importLinkedInText(text: string): Promise<ImportResult> {
  if (globalThis.__coLinkedInBusy) throw new Error("A LinkedIn import is already running.");
  if (!text.trim()) throw new Error("Paste a LinkedIn job alert email (or LinkedIn job links).");
  globalThis.__coLinkedInBusy = true;
  try {
    return await importTexts([text.slice(0, 2_000_000)], 0);
  } finally {
    globalThis.__coLinkedInBusy = false;
  }
}
