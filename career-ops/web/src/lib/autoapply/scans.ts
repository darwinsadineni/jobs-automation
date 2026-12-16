/**
 * scans.ts: "Run scans now" on the Auto-apply page (local fork addition).
 * Runs every active scheduled scan once, one after another, through the same
 * runner the Scheduled scans page uses (web/scripts/scheduled-jobs-runner.mjs),
 * in the background. When they finish, new postings are rated against the
 * candidate's resumes (matcher.ts).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listScheduledJobs } from "@/lib/scheduled-jobs";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { startMatching } from "./matcher";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";

// Jobs a running scan has kept so far, one JSON line each, appended by
// scan-ats-full.mjs (CAREER_OPS_LIVE_OFFERS) the moment it finds them.
const liveFile = () => path.join(autoapplyDir(careerOpsRoot()), "scan-live.ndjson");
export type LiveOffer = { company: string; title: string; url: string; location: string | null; postedAt: string | null; source: string };
export function scanLive(max = 300): LiveOffer[] {
  let text = "";
  try {
    text = fs.readFileSync(liveFile(), "utf8");
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: LiveOffer[] = [];
  for (const line of text.split("\n").reverse()) {
    try {
      const o = JSON.parse(line);
      if (o?.kind !== "offer" || !o.url || seen.has(o.url)) continue;
      seen.add(o.url);
      out.push({ company: String(o.company), title: String(o.title), url: String(o.url), location: o.location ?? null, postedAt: o.postedAt ?? null, source: String(o.source || "").replace(/-full$/, "") });
      if (out.length >= max) break;
    } catch {
      /* partial line while being written */
    }
  }
  return out;
}

type ScanState = { stopRequested?: boolean; sinceDays: number | null; running: boolean; current: string | null; done: number; total: number; found: number; errors: string[]; finishedAt: string | null };
declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyScans: ScanState | undefined;
  // eslint-disable-next-line no-var
  var __coScanChild: ChildProcess | undefined;
}
const S: ScanState = (globalThis.__coAutoapplyScans ??= { sinceDays: null, running: false, current: null, done: 0, total: 0, found: 0, errors: [], finishedAt: null });

export function scanState() {
  return { ...S, live: S.running ? scanLive() : [], jobs: activeScans().map((j) => ({ id: j.id, name: j.name, every: j.every, unit: j.unit, sinceDays: j.filters?.sinceDays, lastRunAt: j.lastRunAt ?? null })) };
}

function activeScans() {
  try {
    return listScheduledJobs().jobs.filter((j) => j.status === "active");
  } catch {
    return [];
  }
}

const ALL_ATS = "greenhouse,lever,ashby,workday,workable,bamboohr,paylocity";

function runOne(runner: string, id: string, sinceDays?: number, shard?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    // --shuffle: a different random sample of companies each run (a capped scan
    // otherwise re-reads the same first companies alphabetically and finds nothing new).
    // --shard i/n (rolling sweep): one slice of every company directory, read whole.
    const pick = shard ? ["--shard", shard] : ["--shuffle", "--limit", "300"];
    // detached: its own process group, so Stop ends the runner AND the scanner it starts.
    const child = spawn(process.execPath, [runner, "--job", id, ...(sinceDays ? ["--since", String(sinceDays)] : []), ...pick, "--ats", ALL_ATS, "--timeout-min", "50"], { cwd: resolveCodeRoot(process.cwd(), process.env), env: { ...process.env, CAREER_OPS_LIVE_OFFERS: liveFile() }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    globalThis.__coScanChild = child;
    child.stdout.on("data", (c: Buffer) => (stdout = (stdout + c.toString()).slice(-200_000)));
    child.stderr.on("data", (c: Buffer) => (stderr = (stderr + c.toString()).slice(-20_000)));
    const timer = setTimeout(() => child.kill("SIGTERM"), 60 * 60_000);
    child.once("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: e.message });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (globalThis.__coScanChild === child) globalThis.__coScanChild = undefined;
      resolve({ code, stdout, stderr });
    });
  });
}

/** Run every active scheduled scan once (window override), and wait for it. */
/** Stop the running scan now (the runner and the scanner under it). */
export function stopScans(): boolean {
  if (!S.running) return false;
  S.stopRequested = true;
  const c = globalThis.__coScanChild;
  if (!c?.pid) return true;
  // End the scanner the runner started (it stops at once); the runner then
  // finishes normally and releases its lock. Only if that fails is the whole
  // group killed (its lock then expires on its own).
  const scanners = (): number[] => {
    try {
      return execFileSync("pgrep", ["-P", String(c.pid)], { encoding: "utf8", windowsHide: true }).split("\n").map(Number).filter((n) => n > 0);
    } catch {
      return [];
    }
  };
  const sig = (pid: number, s: NodeJS.Signals) => {
    try {
      process.kill(pid, s);
    } catch {
      /* already gone */
    }
  };
  const kids = process.platform === "win32" ? [] : scanners();
  if (kids.length) kids.forEach((p) => sig(p, "SIGTERM"));
  else sig(c.pid, "SIGTERM");
  setTimeout(() => {
    if (globalThis.__coScanChild !== c) return;
    scanners().forEach((p) => sig(p, "SIGKILL"));
    if (process.platform !== "win32") sig(-c.pid!, "SIGKILL");
    else c.kill("SIGKILL");
  }, 20_000).unref?.();
  return true;
}

/** Keep the jobs a stopped scan had already found: add them to the Job Scanner list. */
function saveLiveOffers(): number {
  const offers = scanLive(5000).map((o) => ({ url: o.url, company: o.company, title: o.title, location: o.location || "", postedAt: o.postedAt || new Date().toISOString().slice(0, 10), source: `${o.source}-full` }));
  if (!offers.length) return 0;
  try {
    const codeRoot = resolveCodeRoot(process.cwd(), process.env);
    execFileSync(process.execPath, [path.join(codeRoot, "web", "scripts", "pipeline-add.mjs")], { input: JSON.stringify(offers), cwd: codeRoot, env: process.env, timeout: 60_000, windowsHide: true, encoding: "utf8" });
    return offers.length;
  } catch {
    return 0;
  }
}

export async function runScans(sinceDays?: number, shard?: string): Promise<{ ok: boolean; found: number; errors: string[]; reason?: string; stopped?: boolean; kept?: number }> {
  if (S.running) return { ok: false, found: 0, errors: [], reason: "a scan is already running" };
  const jobs = activeScans();
  if (!jobs.length) return { ok: false, found: 0, errors: [], reason: "no active scheduled scans; create one on the Scheduled scans page" };
  const runner = path.join(resolveCodeRoot(process.cwd(), process.env), "web", "scripts", "scheduled-jobs-runner.mjs");
  if (!fs.existsSync(runner)) return { ok: false, found: 0, errors: [], reason: "scheduled scan runner not installed" };
  try {
    fs.mkdirSync(path.dirname(liveFile()), { recursive: true });
    fs.writeFileSync(liveFile(), "");
  } catch {
    /* live list unavailable */
  }
  Object.assign(S, { stopRequested: false, sinceDays: sinceDays ?? null, running: true, current: null, done: 0, total: jobs.length, found: 0, errors: [], finishedAt: null });
  try {
    for (const j of jobs) {
      if (S.stopRequested) break;
      S.current = j.name || "Scheduled scan";
      if (shard) S.current = `${S.current} · slice ${shard}`;
      const r = await runOne(runner, j.id, sinceDays, shard);
      if (S.stopRequested) break;
      if (r.code !== 0) S.errors.push(`${S.current}: ${(r.stderr.trim().split("\n").pop() || "scan failed").slice(0, 200)}`);
      else {
        try {
          S.found += Number(JSON.parse(r.stdout.trim()).rolesFound) || 0;
        } catch {
          /* summary unreadable */
        }
      }
      S.done++;
    }
    if (S.stopRequested) {
      const kept = saveLiveOffers();
      return { ok: false, stopped: true, kept, found: kept, errors: [], reason: "stopped" };
    }
  } finally {
    Object.assign(S, { running: false, stopRequested: false, current: null, finishedAt: new Date().toISOString() });
  }
  return { ok: true, found: S.found, errors: [...S.errors] };
}

export function startScans(sinceDays?: number): { started: boolean; total: number; reason?: string } {
  if (S.running) return { started: false, total: S.total, reason: "already running" };
  const total = activeScans().length;
  if (!total) return { started: false, total: 0, reason: "no active scheduled scans; create one on the Scheduled scans page" };
  void runScans(sinceDays).finally(() => startMatching());
  return { started: true, total };
}
