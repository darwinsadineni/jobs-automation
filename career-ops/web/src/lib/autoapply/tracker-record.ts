/**
 * tracker-record.ts: what auto-apply knows about a tracker row (local fork
 * addition): the job description, required skills, the resume it sent, and
 * the application's status, for the tracker's detail page.
 */
import { careerOpsRoot } from "@/lib/career-ops";
import { readDraft, readQueue } from "./store.mjs";
import { readMatch } from "./matcher";
import { readApplicationRecord, recordFromDraft, type FilledAnswer } from "./application-record";

export type AutoapplyRecord = {
  id: string;
  url: string;
  company: string;
  title: string;
  status: string;
  error: string | null;
  submittedAt: string | null;
  resume: string | null;
  resumeReason: string | null;
  ranking: { name: string; score: number }[];
  skills: { required: string[]; present: string[]; missing: string[] };
  jd: string;
  shots: { before: boolean; after: boolean };
  salary: string;
  evaluation: { score: number; verdict: string; summary: string; strengths: string[]; gaps: string[] } | null;
  resumeSkills: string[];
  answers: FilledAnswer[];
  answersFrom: "submitted" | "draft" | null;
  coverLetter: string;
  report: string | null;
};

const trim = (u: string) => String(u || "").trim().replace(/\/+$/, "");

export function autoapplyRecordFor(trackerNum: string, url?: string): AutoapplyRecord | null {
  const root = careerOpsRoot();
  const n = Number(trackerNum);
  const job = readQueue(root).find((j: { tracker?: number; url: string }) => (Number.isFinite(n) && j.tracker === n) || (url && trim(j.url) === trim(url)));
  if (!job) return null;
  const draft = readDraft(root, job.id) as null | { jd?: string; skills?: AutoapplyRecord["skills"]; resume?: { name: string; reason: string; ranking: { name: string; score: number }[] } };
  const match = readMatch(job.id);
  // The full record saved at submit time; older applications get one built
  // from their saved draft (the planned answers) the first time they are opened.
  let rec = readApplicationRecord(root, job.id);
  if (!rec && job.status === "submitted") {
    try {
      rec = recordFromDraft(root, job);
    } catch {
      rec = null;
    }
  }
  // Saved after the submit time = rebuilt from the draft (planned answers).
  const answersFrom: AutoapplyRecord["answersFrom"] = !rec ? null : job.submittedAt && rec.savedAt > job.submittedAt ? "draft" : "submitted";
  return {
    id: job.id,
    url: job.url,
    company: job.company,
    title: job.title,
    status: job.status,
    error: job.error ?? null,
    submittedAt: job.submittedAt ?? null,
    resume: draft?.resume?.name ?? job.resume ?? match?.resume ?? null,
    resumeReason: draft?.resume?.reason ?? null,
    ranking: draft?.resume?.ranking ?? match?.ranked ?? [],
    skills: draft?.skills ?? (match ? { required: match.skills, present: match.present, missing: match.missing } : { required: [], present: [], missing: [] }),
    jd: draft?.jd || match?.jd || "",
    shots: { before: true, after: true },
    salary: match?.salary || "",
    evaluation: match?.evaluation ? { score: match.evaluation.score, verdict: match.evaluation.verdict, summary: match.evaluation.summary, strengths: match.evaluation.strengths, gaps: match.evaluation.gaps } : null,
    resumeSkills: rec?.resume?.skills ?? [],
    answers: rec?.answers ?? [],
    answersFrom,
    coverLetter: rec?.coverLetter ?? "",
    report: rec?.report ?? null,
  };
}
