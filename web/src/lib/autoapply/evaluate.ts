/**
 * evaluate.ts: "Send to evaluation" on the Auto-apply page (local fork addition).
 *
 * Scores one posting against the candidate's best-fit resumes with the AI
 * (1-5 like career-ops reports), picks the resume to send, and stores the
 * result on the posting's match (data/autoapply/matches/{id}.json →
 * evaluation). The runner then fills + submits with that resume when the
 * score reaches the candidate's minimum, and the tracker row carries it.
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";
import { matchOne, readMatch, writeMatchPublic, type Match } from "./matcher";
import { resumeTextFor, stageResumeText } from "./draft";
import { runPlannerJson } from "./planner-json";
import { readQuestionnaire, questionnaireText } from "./questionnaire.mjs";
import { liveStep } from "./live";

export type Evaluation = {
  score: number; // 1.0 - 5.0
  verdict: "Apply" | "Consider" | "Skip";
  resume: string;
  summary: string;
  strengths: string[];
  gaps: string[];
  evaluatedAt: string;
};

export async function evaluateJob(p: { id: string; url: string; company: string; title: string; location: string; postedAt?: string }, cliId = process.env.CAREER_OPS_CLI || "claude"): Promise<Evaluation> {
  const root = careerOpsRoot();
  // Re-rate when the saved match has no real description (e.g. rated before
  // the page reader existed), so the AI judges the posting, not just its title.
  const saved = readMatch(p.id);
  const match: Match = saved && saved.jd.length >= 400 ? saved : await matchOne({ ...p, postedAt: p.postedAt || saved?.postedAt || "" });
  // The read-only planner reads files inside the root: stage the JD and the top resumes.
  const jdRel = path.posix.join("data", "autoapply", "jd", `${p.id}.txt`);
  fs.mkdirSync(path.join(autoapplyDir(root), "jd"), { recursive: true });
  fs.writeFileSync(path.join(root, jdRel), match.jd || `${p.title} at ${p.company} (${p.location}). Full description not available; judge from the title.`);
  const top = match.ranked.slice(0, 2);
  const resumes = top.map((r) => `- ${r.name} (keyword match ${r.score}): ${stageResumeText(r.name, resumeTextFor(r.name))}`).join("\n");
  const prompt = `Evaluate this job for the candidate and choose which of their resumes to send.

JOB: "${p.title}" at ${p.company} (${p.location || "location not stated"})
Job description file: ${jdRel}
Candidate's resumes (read each file):
${resumes}
Candidate's own answers (work authorization, sponsorship, salary, location, relocation):
${questionnaireText(readQuestionnaire(root)) || "(none)"}

Score the fit from 1.0 to 5.0 the way a careful recruiter would: role and seniority match, required skills and years the resume actually shows, domain, location / on-site requirements vs the candidate's answers, sponsorship vs the posting's stated policy, pay vs the candidate's range. Do not invent experience the resume does not show.
verdict: "Apply" (score >= 3.5), "Consider" (2.5 - 3.4), "Skip" (< 2.5 or a hard blocker such as "no sponsorship" when the candidate needs it, a clearance they don't hold, or a required license/degree they lack).

Output ONLY JSON: {"score": 3.8, "verdict": "Apply", "resume": "<exact resume name from the list>", "summary": "one or two sentences", "strengths": ["..."], "gaps": ["..."]}`;
  liveStep(`Evaluating ${p.company}: ${p.title}…`);
  const out = await runPlannerJson<Partial<Evaluation>>(prompt, 6, cliId, `evaluate ${p.company} ${p.title}`);
  const names = new Set(match.ranked.map((r) => r.name));
  const score = Math.max(1, Math.min(5, Number(out.score) || 0));
  if (!Number(out.score)) throw new Error("the AI returned no score");
  const ev: Evaluation = {
    score: Math.round(score * 10) / 10,
    verdict: out.verdict === "Apply" || out.verdict === "Consider" || out.verdict === "Skip" ? out.verdict : score >= 3.5 ? "Apply" : score >= 2.5 ? "Consider" : "Skip",
    resume: out.resume && names.has(out.resume) ? out.resume : match.resume,
    summary: String(out.summary || "").slice(0, 600),
    strengths: (Array.isArray(out.strengths) ? out.strengths : []).map(String).slice(0, 6),
    gaps: (Array.isArray(out.gaps) ? out.gaps : []).map(String).slice(0, 6),
    evaluatedAt: new Date().toISOString(),
  };
  writeMatchPublic({ ...match, evaluation: ev });
  liveStep(`${p.company}: ${ev.score}/5 (${ev.verdict}), resume ${ev.resume}.`);
  return ev;
}
