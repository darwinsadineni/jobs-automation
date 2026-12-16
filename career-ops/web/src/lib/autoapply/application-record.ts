/**
 * application-record.ts: the full record of one auto-applied application
 * (local fork addition).
 *
 * Saved when Submit is clicked and finished when the tracker row is written:
 *   - data/autoapply/applications/{id}.json — structured, for the tracker page
 *   - reports/{num}-{company}-{date}.md     — linked from the tracker row
 *
 * Holds: job link, job description, skills the job asks for (on / not on the
 * resume), the resume sent and the skills it lists, every answer that was
 * filled in, the cover letter, pay and the evaluation.
 */
import fs from "node:fs";
import path from "node:path";
import type { ApplyField } from "@/lib/apply/extract";
import { autoapplyDir, readDraft } from "./store.mjs";
import { readMatch } from "./matcher";
import { resumeTextFor, type Draft, type DraftField } from "./draft";
import { resumeSkillList } from "./resume-skills.mjs";

export type FilledAnswer = { question: string; answer: string; required: boolean; source?: string };

export type ApplicationRecord = {
  id: string;
  url: string;
  company: string;
  title: string;
  location: string;
  ats: string;
  status: "submitting" | "submitted";
  submittedAt: string | null;
  tracker: number | null;
  report: string | null; // reports/... relative to the data root
  resume: { name: string; file: string | null; reason: string; ranking: { name: string; score: number }[]; skills: string[] } | null;
  jobSkills: { required: string[]; present: string[]; missing: string[] };
  salary: string;
  evaluation: { score: number; verdict: string; summary: string; strengths: string[]; gaps: string[] } | null;
  jd: string;
  answers: FilledAnswer[];
  coverLetter: string;
  savedAt: string;
};

const recDir = (root: string) => path.join(autoapplyDir(root), "applications");
const recFile = (root: string, id: string) => {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("autoapply: bad application id");
  return path.join(recDir(root), `${id}.json`);
};

export function readApplicationRecord(root: string, id: string): ApplicationRecord | null {
  try {
    return JSON.parse(fs.readFileSync(recFile(root, id), "utf8"));
  } catch {
    return null;
  }
}

export function saveApplicationRecord(root: string, rec: ApplicationRecord) {
  writeRecord(root, rec);
}

function writeRecord(root: string, rec: ApplicationRecord) {
  fs.mkdirSync(recDir(root), { recursive: true });
  const f = recFile(root, rec.id);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(rec, null, 1));
  fs.renameSync(`${f}.tmp`, f);
}

function safeResumeText(name: string): string {
  try {
    return resumeTextFor(name);
  } catch {
    return "";
  }
}

const TRUE = /^(true|yes|on|1|checked)$/i;
const human = (s: string) => s.replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();

/** The answers as filled in on the form, in form order, readable. */
export function filledAnswers(fields: Pick<ApplyField, "id" | "type" | "label" | "required" | "nativeName">[], answers: Record<string, string>, opts: { resumeName?: string; sources?: Record<string, string> } = {}): FilledAnswer[] {
  const out: FilledAnswer[] = [];
  // Checkbox groups (one question, many boxes sharing a name) become one line.
  const groups = new Map<string, string[]>();
  for (const f of fields) if (f.type === "checkbox" && f.nativeName) groups.set(f.nativeName, [...(groups.get(f.nativeName) ?? []), f.id]);
  const done = new Set<string>();
  for (const f of fields) {
    const a = String(answers[f.id] ?? "").trim();
    const source = opts.sources?.[f.id];
    if (f.type === "checkbox" && f.nativeName && (groups.get(f.nativeName)?.length ?? 0) > 1) {
      if (done.has(f.nativeName)) continue;
      done.add(f.nativeName);
      const members = fields.filter((x) => x.type === "checkbox" && x.nativeName === f.nativeName);
      const picked = members.filter((x) => TRUE.test(String(answers[x.id] ?? "").trim())).map((x) => x.label);
      if (picked.length || members.some((x) => x.required)) out.push({ question: human(f.nativeName), answer: picked.join(", ") || "(none)", required: members.some((x) => x.required), source });
      continue;
    }
    if (f.type === "checkbox") {
      if (TRUE.test(a)) out.push({ question: f.label, answer: "Yes (checked)", required: f.required, source });
      else if (f.required) out.push({ question: f.label, answer: "No (unchecked)", required: true, source });
      continue;
    }
    if (f.type === "file") {
      if (/resume|cv/i.test(f.label) && opts.resumeName) out.push({ question: f.label, answer: `${opts.resumeName} (uploaded)`, required: f.required, source: "resume" });
      else if (/cover/i.test(f.label) && a) out.push({ question: f.label, answer: "Cover letter (uploaded)", required: f.required, source });
      continue;
    }
    if (!a && !f.required) continue;
    out.push({ question: f.label, answer: a || "(left blank)", required: f.required, source });
  }
  return out;
}

/** Called just before Submit is clicked: what is about to be sent. */
export function snapshotApplication(root: string, job: { id: string; url: string; company: string; title: string; location?: string; ats?: string }, draft: Draft, fields: ApplyField[], answers: Record<string, string>) {
  const match = readMatch(job.id);
  const sources = Object.fromEntries(draft.fields.map((f: DraftField) => [f.id, f.source]));
  const resumeName = draft.resume?.name ?? match?.evaluation?.resume ?? match?.resume ?? "";
  const prev = readApplicationRecord(root, job.id);
  const rec: ApplicationRecord = {
    id: job.id,
    url: job.url,
    company: job.company,
    title: job.title,
    location: job.location || match?.location || "",
    ats: job.ats || draft.ats || "",
    status: prev?.status === "submitted" ? "submitted" : "submitting",
    submittedAt: prev?.submittedAt ?? null,
    tracker: prev?.tracker ?? null,
    report: prev?.report ?? null,
    resume: resumeName
      ? { name: resumeName, file: draft.resume?.upload ?? null, reason: draft.resume?.reason ?? "", ranking: draft.resume?.ranking ?? match?.ranked ?? [], skills: resumeSkillList(safeResumeText(resumeName)) }
      : null,
    jobSkills: draft.skills?.required?.length || !match ? (draft.skills ?? { required: [], present: [], missing: [] }) : (match ? { required: match.skills, present: match.present, missing: match.missing } : { required: [], present: [], missing: [] }),
    salary: match?.salary || "",
    evaluation: match?.evaluation ? { score: match.evaluation.score, verdict: match.evaluation.verdict, summary: match.evaluation.summary, strengths: match.evaluation.strengths, gaps: match.evaluation.gaps } : null,
    jd: draft.jd || match?.jd || "",
    answers: filledAnswers(fields, answers, { resumeName, sources }),
    coverLetter: String(draft.coverLetter || "").trim(),
    savedAt: new Date().toISOString(),
  };
  writeRecord(root, rec);
  return rec;
}

/** Record built from the saved draft, for applications sent before records existed. */
export function recordFromDraft(root: string, job: { id: string; url: string; company: string; title: string; location?: string; ats?: string; submittedAt?: string; tracker?: number }): ApplicationRecord | null {
  const draft = readDraft(root, job.id) as Draft | null;
  if (!draft) return null;
  const answers = Object.fromEntries(draft.fields.map((f) => [f.id, f.answer]));
  const rec = snapshotApplication(root, job, draft, draft.fields, answers);
  const done: ApplicationRecord = { ...rec, status: "submitted", submittedAt: job.submittedAt ?? rec.submittedAt, tracker: job.tracker ?? rec.tracker };
  writeRecord(root, done);
  return done;
}

const cell = (s: string) => String(s ?? "").replace(/\|/g, "/").replace(/\s*\n\s*/g, " ").trim() || "—";

export function applicationMarkdown(rec: ApplicationRecord, date: string): string {
  const ev = rec.evaluation;
  const L: string[] = [];
  L.push(`# Application: ${rec.company} — ${rec.title}`, "");
  L.push(`**Date:** ${date}`);
  L.push(`**URL:** ${rec.url}`);
  L.push(`**Via:** Auto-apply`);
  L.push(`**Score:** ${ev ? `${ev.score.toFixed(1)}/5` : "N/A"}`);
  L.push(`**Decision:** Applied`);
  L.push(`**Legitimacy:** Not assessed`);
  L.push(`**Resume sent:** ${rec.resume?.name ?? "—"}`);
  L.push(`**PDF:** —`, "");
  L.push(`Submitted by Auto-apply${rec.submittedAt ? ` on ${new Date(rec.submittedAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}.`, "");
  L.push("---", "", "## Application", "", "| Field | Value |", "|---|---|");
  L.push(`| Job link | ${rec.url} |`);
  L.push(`| Company | ${cell(rec.company)} |`);
  L.push(`| Role | ${cell(rec.title)} |`);
  if (rec.location) L.push(`| Location | ${cell(rec.location)} |`);
  if (rec.ats) L.push(`| Applied through | ${cell(rec.ats)} |`);
  if (rec.salary) L.push(`| Pay | ${cell(rec.salary)} |`);
  L.push(`| Resume sent | ${cell(rec.resume?.name ?? "")} |`);
  if (rec.resume?.ranking?.length) L.push(`| Resume ranking | ${cell(rec.resume.ranking.map((r) => `${r.name} ${Math.round(r.score)}`).join(", "))} |`);
  if (rec.resume?.reason) L.push(`| Why this resume | ${cell(rec.resume.reason)} |`);
  if (ev) L.push(`| Evaluation | ${ev.score.toFixed(1)}/5, ${cell(ev.verdict)}: ${cell(ev.summary)} |`);
  L.push("");
  L.push("## Skills in the job description", "");
  L.push(`- **On your resume:** ${rec.jobSkills.present.join(", ") || "—"}`);
  L.push(`- **Not on your resume:** ${rec.jobSkills.missing.join(", ") || "—"}`, "");
  L.push("## Skills on the resume sent", "");
  L.push(rec.resume?.skills.length ? rec.resume.skills.join(", ") : "—", "");
  if (ev && (ev.strengths.length || ev.gaps.length)) {
    L.push("## Evaluation", "");
    for (const s of ev.strengths) L.push(`- ✅ ${s}`);
    for (const g of ev.gaps) L.push(`- ⚠️ ${g}`);
    L.push("");
  }
  L.push("## Answers submitted", "", "| Question | Answer |", "|---|---|");
  for (const a of rec.answers) L.push(`| ${cell(a.question)}${a.required ? " *" : ""} | ${cell(a.answer)} |`);
  if (!rec.answers.length) L.push("| — | — |");
  L.push("", "\\* required on the form", "");
  if (rec.coverLetter) L.push("## Cover letter", "", rec.coverLetter, "");
  L.push("## Job Description (archived verbatim)", "");
  L.push(rec.jd || `Not available; see ${rec.url}`, "");
  return L.join("\n");
}

/** Write reports/{num}-{slug}-{date}.md; returns the root-relative path. */
export function writeApplicationReport(root: string, rec: ApplicationRecord, num: string, date: string): string {
  const slug = rec.company.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "company";
  const rel = path.posix.join("reports", `${num}-${slug}-${date}.md`);
  fs.mkdirSync(path.join(root, "reports"), { recursive: true });
  fs.writeFileSync(path.join(root, rel), applicationMarkdown(rec, date));
  return rel;
}

/** After the tracker row is written: mark the record submitted. */
export function finishApplicationRecord(root: string, id: string, patch: { tracker: number | null; report: string | null; submittedAt: string }) {
  const rec = readApplicationRecord(root, id);
  if (!rec) return null;
  const next: ApplicationRecord = { ...rec, ...patch, status: "submitted" };
  writeRecord(root, next);
  return next;
}
