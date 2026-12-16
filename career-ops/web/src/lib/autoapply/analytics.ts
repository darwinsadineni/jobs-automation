/**
 * analytics.ts: numbers for the Application analytics tab (local fork addition).
 * Read-only: the auto-apply queue, saved ratings (matches/), the scanner's
 * rejected list, per-application records, and the tracker's status for each
 * sent application (Applied → Responded / Interview / Offer / Rejected).
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, readApplications } from "@/lib/career-ops";
import { canonStatus } from "@/lib/format";
import { autoapplyDir, readQueue } from "./store.mjs";
import { newPostings, readDismissed, type Match } from "./matcher";
import { readApplicationRecord } from "./application-record";

type Job = { id: string; url: string; company: string; title: string; ats: string; status: string; added?: string; updated?: string; submittedAt?: string; tracker?: number; score?: number; verdict?: string; resume?: string; error?: string | null };

export type Bar = { label: string; value: number; note?: string };
export type AppRow = { id: string; company: string; title: string; ats: string; date: string; resume: string; match: number | null; score: number | null; outcome: string; tracker: number | null; pay: string };

export type Analytics = {
  totals: { scanned: number; waiting: number; rejected: number; sent: number; evaluated: number; applied: number; inProgress: number; failed: number; needsYou: number; skipped: number; responses: number; interviews: number; offers: number; declined: number };
  rates: { applySuccess: number | null; responseRate: number | null; interviewRate: number | null; medianMinutesToApply: number | null; avgMatchApplied: number | null; avgScoreApplied: number | null };
  funnel: Bar[];
  perDay: { date: string; value: number }[];
  byAts: { ats: string; applied: number; failed: number; other: number; rate: number | null }[];
  byResume: { resume: string; applied: number; avgMatch: number | null; responses: number }[];
  scoreDist: Bar[];
  matchDist: Bar[];
  topSkills: Bar[];
  topGaps: Bar[];
  failReasons: Bar[];
  outcomes: Bar[];
  pay: { listed: number; medianLow: number | null; medianHigh: number | null };
  recent: AppRow[];
};

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const top = (counts: Map<string, number>, n: number): Bar[] =>
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([label, value]) => ({ label, value }));
const bump = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

function readAllMatches(): Map<string, Match> {
  const dir = path.join(autoapplyDir(careerOpsRoot()), "matches");
  const out = new Map<string, Match>();
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as Match;
      if (m?.id) out.set(m.id, m);
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}

/** "$90,000 - $122,000/year" → [90000, 122000]; hourly ×2080; "120K" → 120000. Yearly USD only. */
export function payRange(s: string): [number, number] | null {
  if (!s) return null;
  const nums = [...s.matchAll(/\$\s?([\d,.]+)\s*([kK])?/g)].map((m) => {
    let v = Number(m[1].replace(/,/g, ""));
    if (m[2]) v *= 1000;
    return v;
  });
  if (!nums.length || nums.some((v) => !Number.isFinite(v))) return null;
  const hourly = /hour|hr\b/i.test(s) || nums[0] < 300;
  const [lo, hi] = [nums[0], nums[1] ?? nums[0]].map((v) => (hourly ? v * 2080 : v));
  return lo >= 15_000 && lo <= 1_000_000 ? [lo, Math.max(lo, hi)] : null;
}

/** Group an error message into a short, readable reason. */
export function failReason(err: string): string {
  const e = err.toLowerCase();
  if (/workday|needs an account|sign in|login|log in|create an account/.test(e)) return "Needs an account / sign-in";
  if (/captcha|bot check|human/.test(e)) return "Captcha / bot check";
  if (/verification code|emailed you/.test(e)) return "Email code not entered";
  if (/hit your .*limit|ai is unavailable|usage limit|ai .*unavailable|claude/.test(e)) return "AI unavailable";
  if (/timeout .*exceeded|locator\.click|intercepts pointer/.test(e)) return "A button could not be clicked";
  if (/submit button|no submit/.test(e)) return "No Submit button found";
  if (/required|still rejects|missing|validation|would not continue/.test(e)) return "Form rejected an answer";
  if (/cover letter/.test(e)) return "Cover letter required";
  if (/no confirmation|clicked submit/.test(e)) return "Sent, but no confirmation seen";
  if (/expired|closed|404|not found|no longer/.test(e)) return "Posting closed";
  if (/form did not load|no form|could not open|unsupported/.test(e)) return "Form did not load";
  return "Other";
}

export function autoapplyAnalytics(): Analytics {
  const root = careerOpsRoot();
  const queue = readQueue(root) as Job[];
  const matches = readAllMatches();
  const dismissed = readDismissed();
  const waiting = newPostings();
  const inQueue = new Set(queue.map((j) => j.id));

  // Tracker outcome per tracker number.
  const trackerStatus = new Map<number, string>();
  try {
    // canonStatus gives tokens like "APPLIED" / "INTERVIEW": show them as "Applied" / "Interview".
    const label = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);
    for (const a of readApplications()) trackerStatus.set(Number(a.n), label(canonStatus(a.status) || a.status));
  } catch {
    /* tracker unreadable: outcomes stay "Applied" */
  }

  const applied = queue.filter((j) => j.status === "submitted");
  const outcomeOf = (j: Job) => (j.tracker && trackerStatus.get(j.tracker)) || "Applied";
  const outcomeCount = new Map<string, number>();
  for (const j of applied) bump(outcomeCount, outcomeOf(j));
  const RESPONDED = ["Responded", "Assessment", "Interview", "Offer", "Hired", "Rejected"];
  const responses = applied.filter((j) => RESPONDED.includes(outcomeOf(j))).length;
  const interviews = applied.filter((j) => ["Interview", "Offer", "Hired"].includes(outcomeOf(j))).length;
  const offers = applied.filter((j) => ["Offer", "Hired"].includes(outcomeOf(j))).length;
  const declined = applied.filter((j) => outcomeOf(j) === "Rejected").length;

  const failed = queue.filter((j) => j.status === "failed");
  const needsYou = queue.filter((j) => j.status === "needs_you");
  const skipped = queue.filter((j) => j.status === "skipped");
  const inProgress = queue.filter((j) => ["pending", "drafting", "needs_review", "confirmed", "submitting", "needs_code"].includes(j.status));
  const evaluated = queue.filter((j) => typeof j.score === "number" && j.score > 0);
  const scannedIds = new Set<string>([...matches.keys(), ...queue.map((j) => j.id), ...dismissed, ...waiting.map((p) => p.id)]);
  const rejected = [...dismissed].filter((id) => !inQueue.has(id)).length;

  const matchOf = (j: Job) => matches.get(j.id) ?? null;
  const appliedMatch = applied.map((j) => matchOf(j)?.score).filter((x): x is number => typeof x === "number");
  const appliedScore = applied.map((j) => j.score).filter((x): x is number => typeof x === "number" && x > 0);
  const minutes = applied
    .map((j) => (j.added && j.submittedAt ? (Date.parse(j.submittedAt) - Date.parse(j.added)) / 60_000 : NaN))
    .filter((x) => Number.isFinite(x) && x >= 0);
  const attempted = applied.length + failed.length;

  // Applications per day, last 30 days (zero-filled).
  const perDayMap = new Map<string, number>();
  for (const j of applied) if (j.submittedAt) bump(perDayMap, j.submittedAt.slice(0, 10));
  const perDay: Analytics["perDay"] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    perDay.push({ date: d, value: perDayMap.get(d) ?? 0 });
  }

  // By ATS.
  const atsMap = new Map<string, { applied: number; failed: number; other: number }>();
  for (const j of queue) {
    const k = j.ats || "other";
    const r = atsMap.get(k) ?? { applied: 0, failed: 0, other: 0 };
    if (j.status === "submitted") r.applied++;
    else if (j.status === "failed" || j.status === "needs_you") r.failed++;
    else r.other++;
    atsMap.set(k, r);
  }
  const byAts = [...atsMap.entries()]
    .map(([ats, r]) => ({ ats, ...r, rate: pct(r.applied, r.applied + r.failed) }))
    .sort((a, b) => b.applied + b.failed - (a.applied + a.failed));

  // By resume.
  const resMap = new Map<string, { applied: number; matches: number[]; responses: number }>();
  for (const j of applied) {
    const rec = readApplicationRecord(root, j.id);
    const name = rec?.resume?.name || j.resume || matchOf(j)?.resume || "Unknown";
    const r = resMap.get(name) ?? { applied: 0, matches: [], responses: 0 };
    r.applied++;
    const ms = matchOf(j)?.score;
    if (typeof ms === "number") r.matches.push(ms);
    if (RESPONDED.includes(outcomeOf(j))) r.responses++;
    resMap.set(name, r);
  }
  const byResume = [...resMap.entries()]
    .map(([resume, r]) => ({ resume, applied: r.applied, avgMatch: r.matches.length ? Math.round(r.matches.reduce((a, b) => a + b, 0) / r.matches.length) : null, responses: r.responses }))
    .sort((a, b) => b.applied - a.applied);

  // Evaluation scores (every evaluated job) and resume match (applied jobs).
  const scoreBins = ["1–1.9", "2–2.9", "3–3.9", "4–4.9", "5"];
  const scoreCount = new Map(scoreBins.map((b) => [b, 0]));
  for (const j of evaluated) bump(scoreCount, scoreBins[Math.min(4, Math.max(0, Math.floor((j.score ?? 1) - 1)))]);
  const matchBins = ["0–19%", "20–39%", "40–59%", "60–79%", "80–100%"];
  const matchCount = new Map(matchBins.map((b) => [b, 0]));
  for (const v of appliedMatch) bump(matchCount, matchBins[Math.min(4, Math.floor(v / 20))]);

  // Skills across applied jobs: asked-for and on the resume vs asked-for and missing.
  const have = new Map<string, number>();
  const gaps = new Map<string, number>();
  for (const j of applied) {
    const rec = readApplicationRecord(root, j.id);
    const sk = rec?.jobSkills.required.length ? rec.jobSkills : matchOf(j) ? { present: matchOf(j)!.present, missing: matchOf(j)!.missing } : null;
    if (!sk) continue;
    for (const k of sk.present) bump(have, k);
    for (const k of sk.missing) bump(gaps, k);
  }

  // Why applications did not go through.
  const reasons = new Map<string, number>();
  for (const j of [...failed, ...needsYou]) bump(reasons, failReason(j.error || ""));

  // Pay listed on applied jobs.
  const lows: number[] = [];
  const highs: number[] = [];
  for (const j of applied) {
    const r = payRange(matchOf(j)?.salary || "");
    if (r) {
      lows.push(r[0]);
      highs.push(r[1]);
    }
  }

  const funnel: Bar[] = [
    { label: "Scanned", value: scannedIds.size },
    { label: "Sent to evaluation / queue", value: queue.length },
    { label: "Evaluated by AI", value: evaluated.length, note: "AI score 1-5" },
    { label: "Applied", value: applied.length },
    { label: "Heard back", value: responses },
    { label: "Interview", value: interviews },
    { label: "Offer", value: offers },
  ];

  const recent: AppRow[] = [...applied]
    .sort((a, b) => String(b.submittedAt || "").localeCompare(String(a.submittedAt || "")))
    .map((j) => {
      const m = matchOf(j);
      return {
        id: j.id,
        company: j.company,
        title: j.title,
        ats: j.ats,
        date: (j.submittedAt || "").slice(0, 10),
        resume: (readApplicationRecord(root, j.id)?.resume?.name || j.resume || m?.resume || "").replace(/^[^_]+_[^_]+_/, "").replace(/_/g, " "),
        match: typeof m?.score === "number" ? m.score : null,
        score: typeof j.score === "number" && j.score > 0 ? j.score : null,
        outcome: outcomeOf(j),
        tracker: j.tracker ?? null,
        pay: m?.salary || "",
      };
    });

  return {
    totals: { scanned: scannedIds.size, waiting: waiting.length, rejected, sent: queue.length, evaluated: evaluated.length, applied: applied.length, inProgress: inProgress.length, failed: failed.length, needsYou: needsYou.length, skipped: skipped.length, responses, interviews, offers, declined },
    rates: {
      applySuccess: pct(applied.length, attempted),
      responseRate: pct(responses, applied.length),
      interviewRate: pct(interviews, applied.length),
      medianMinutesToApply: median(minutes),
      avgMatchApplied: appliedMatch.length ? Math.round(appliedMatch.reduce((a, b) => a + b, 0) / appliedMatch.length) : null,
      avgScoreApplied: appliedScore.length ? Math.round((appliedScore.reduce((a, b) => a + b, 0) / appliedScore.length) * 10) / 10 : null,
    },
    funnel,
    perDay,
    byAts,
    byResume,
    scoreDist: scoreBins.map((label) => ({ label, value: scoreCount.get(label) ?? 0 })),
    matchDist: matchBins.map((label) => ({ label, value: matchCount.get(label) ?? 0 })),
    topSkills: top(have, 12),
    topGaps: top(gaps, 12),
    failReasons: top(reasons, 10),
    outcomes: top(outcomeCount, 10),
    pay: { listed: lows.length, medianLow: median(lows), medianHigh: median(highs) },
    recent,
  };
}
