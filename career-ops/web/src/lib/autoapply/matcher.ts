/**
 * matcher.ts: rate the candidate's resumes against every new posting
 * (local fork addition).
 *
 * For each unchecked row in data/pipeline.md (what the scans found) that is
 * not in auto-apply yet: fetch the job description without a browser
 * (fetch-jd.mjs), run the resume picker, and store the result in
 * data/autoapply/matches/{id}.json: best resume, score, ranking, the
 * posting's important skills (which the resume has / lacks) and the JD text.
 * Runs in the background in the web server; the page polls its progress.
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir, jobId, parsePipeline, readDraft, readQueue } from "./store.mjs";
import { pickResume } from "./draft";
import { runCore } from "./core-scripts";
import { findSalary } from "./salary-find.mjs";
import { pageJobText } from "./page-jd";
import type { Evaluation } from "./evaluate";

export type Match = {
  id: string;
  url: string;
  company: string;
  title: string;
  location: string;
  postedAt: string;
  resume: string;
  score: number;
  ranked: { name: string; score: number }[];
  skills: string[];
  present: string[];
  missing: string[];
  jd: string;
  jdSource: "fetched" | "page" | "none";
  salary: string;
  matchedAt: string;
  evaluation?: Evaluation;
};

type MatcherState = { running: boolean; done: number; total: number; current: string | null; lastError: string | null };
declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyMatcher: MatcherState | undefined;
}
const M: MatcherState = (globalThis.__coAutoapplyMatcher ??= { running: false, done: 0, total: 0, current: null, lastError: null });

const matchesDir = () => path.join(autoapplyDir(careerOpsRoot()), "matches");

export function readMatch(id: string): Match | null {
  if (!/^[0-9a-f]{12}$/.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(matchesDir(), `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

export function writeMatchPublic(m: Match) {
  writeMatch(m);
}

function writeMatch(m: Match) {
  fs.mkdirSync(matchesDir(), { recursive: true });
  const file = path.join(matchesDir(), `${m.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(m, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}

const dismissedFile = () => path.join(autoapplyDir(careerOpsRoot()), "dismissed.json");
export function readDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(fs.readFileSync(dismissedFile(), "utf8")));
  } catch {
    return new Set();
  }
}
export function dismiss(ids: string[]) {
  const d = readDismissed();
  for (const id of ids) if (/^[0-9a-f]{12}$/.test(id)) d.add(id);
  fs.mkdirSync(path.dirname(dismissedFile()), { recursive: true });
  fs.writeFileSync(dismissedFile(), JSON.stringify([...d]));
}

/** New postings from the scans: unchecked inbox rows not yet in auto-apply. */
export function newPostings(): { id: string; url: string; company: string; title: string; location: string; postedAt: string; compensation: string }[] {
  const root = careerOpsRoot();
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
  } catch {
    return [];
  }
  const inQueue = new Set(readQueue(root).map((j: { id: string }) => j.id));
  for (const id of readDismissed()) inQueue.add(id);
  const posted = new Map<string, string>();
  const comp = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^- \[ \] (https?:\/\/\S+).*?posted:\s*(\d{4}-\d{2}-\d{2})/.exec(line);
    if (m) posted.set(m[1], m[2]);
    const c = /^- \[ \] (https?:\/\/\S+)(.*)$/.exec(line);
    if (c) {
      const parts = c[2].split("|").map((x) => x.trim()).filter((x) => x && !/^posted:/.test(x));
      if (parts[3] && /\d/.test(parts[3])) comp.set(c[1], parts[3]);
    }
  }
  return parsePipeline(text)
    .map((p: { url: string; company: string; title: string; location: string }) => ({ ...p, id: jobId(p.url), postedAt: posted.get(p.url) || "", compensation: comp.get(p.url) || "" }))
    .filter((p: { id: string }) => !inQueue.has(p.id));
}

export async function matchOne(p: { id: string; url: string; company: string; title: string; location: string; postedAt: string; compensation?: string }): Promise<Match> {
  let jd = "";
  try {
    jd = runCore("fetch-jd", [p.url], 30_000).trim();
  } catch {
    /* no API text for this ATS */
  }
  let source: Match["jdSource"] = jd ? "fetched" : "none";
  if (jd.length < 400) {
    // No description API (Workday, JS-rendered sites): read the posting page.
    try {
      const t = await pageJobText(p.url);
      if (t.length > jd.length) {
        jd = t;
        source = "page";
      }
    } catch {
      /* page unreachable: rate on the title alone */
    }
  }
  const picked = await pickResume(jd || p.title, p.title);
  const prev = readMatch(p.id);
  const { compensation, ...rest } = p;
  const m: Match = {
    ...rest,
    salary: compensation || findSalary(jd),
    ...(prev?.evaluation ? { evaluation: prev.evaluation } : {}),
    resume: picked.best.name,
    score: Math.round(picked.best.score ?? 0),
    ranked: picked.ranked.map((r) => ({ name: r.name, score: Math.round(r.score) })),
    skills: (picked.skills || []).slice(0, 25),
    present: (picked.best.present || []).slice(0, 25),
    missing: (picked.best.missing || []).slice(0, 25),
    jd: jd.slice(0, 40_000),
    jdSource: source,
    matchedAt: new Date().toISOString(),
  };
  writeMatch(m);
  return m;
}

export function matcherState() {
  return { ...M };
}

/** Rate every new posting that has no match yet (or `force` to redo all). */
export function startMatching(force = false): { started: boolean; total: number } {
  if (M.running) return { started: false, total: M.total };
  const root = careerOpsRoot();
  // Also applications already in auto-apply whose draft has no saved JD/skills
  // (sent before those were stored), so the tracker can show them.
  const backfill = readQueue(root)
    .filter((j: { id: string; status: string }) => ["submitted", "needs_review", "failed", "needs_code"].includes(j.status) && !readMatch(j.id) && !(readDraft(root, j.id) as { jd?: string } | null)?.jd)
    .map((j: { id: string; url: string; company: string; title: string; location?: string }) => ({ id: j.id, url: j.url, company: j.company, title: j.title, location: j.location || "", postedAt: "", compensation: "" }));
  const todo = [...newPostings().filter((p) => force || !readMatch(p.id)), ...backfill];
  if (!todo.length) return { started: false, total: 0 };
  Object.assign(M, { running: true, done: 0, total: todo.length, current: null, lastError: null });
  void (async () => {
    try {
      // A few at a time: fetch-jd is HTTP-bound.
      const queue = [...todo];
      const worker = async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          M.current = `${p.company}: ${p.title}`;
          try {
            await matchOne(p);
          } catch (e) {
            M.lastError = `${p.company}: ${(e as Error).message.slice(0, 120)}`;
          }
          M.done++;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } finally {
      Object.assign(M, { running: false, current: null });
    }
  })();
  return { started: true, total: todo.length };
}

/** New postings with their match (null while still being rated), best first. */
export function listMatches() {
  return newPostings()
    .map((p) => ({ ...p, match: readMatch(p.id) }))
    .sort((a, b) => (b.match?.score ?? -1) - (a.match?.score ?? -1));
}
