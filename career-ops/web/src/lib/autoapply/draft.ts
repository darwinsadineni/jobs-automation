/**
 * draft.ts: the auto-apply DRAFT pass (local fork addition).
 *
 * For one queued posting: open the form (existing apply session), pick the best
 * resume, answer from the answer bank first and the read-only planner second,
 * fill the form to prove the answers land, screenshot it, save the draft, close
 * the browser. Never submits: submitting is submit.ts, and only after the
 * candidate's Confirm on the review page.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getSession, fillSession, closeSession, setApplyHeadless } from "@/lib/apply/session";
setApplyHeadless(true);
declare global {
  // eslint-disable-next-line no-var
  var __coAiDown: string | null | undefined;
}
import type { ApplyField } from "@/lib/apply/extract";
import { verifyFill } from "@/lib/apply/diagnose";
import { buildAnswerPrompt } from "@/lib/apply/answer-prompt.mjs";
import { careerOpsRoot, readMemory } from "@/lib/career-ops";
import { runCore } from "./core-scripts";
import { profileRef } from "@/lib/core/profile-path.mjs";
import { readIdentity, profileAnswer } from "./profile-answers.mjs";
import { openWithAssist } from "./open-assist";
import { applicationEmailNote } from "./application-email.mjs";
import { COVER_FIELD_ID, coverPromptField, isCoverField, isResumeField, renderCoverPdf, attachCover, attachResume } from "./cover";
import { fixEmptyDropdowns } from "./live-fill";
import { runPlannerJson, isAiUnavailable } from "./planner-json";
import { readMatch } from "./matcher";
import { superviseForm, type ReviewResult } from "./supervise";
import { liveBegin, liveAttach, liveStep, liveEnd } from "./live";
import { readQuestionnaire, questionnaireAnswer, questionnaireText } from "./questionnaire.mjs";
import {
  autoapplyDir, readQueue, updateJob, writeDraft, readAnswerBank, bankAnswer, isSensitive,
} from "./store.mjs";

export type DraftField = ApplyField & { answer: string; source: "bank" | "ai" | "profile" | "questionnaire" | "resume" | "none"; open: boolean; sensitive: boolean };

export type Draft = {
  id: string;
  url: string;
  company: string;
  title: string;
  ats: string;
  resume: { name: string; upload: string; reason: string; ranking: { name: string; score: number }[] } | null;
  fields: DraftField[];
  issues: { level: string; code: string; message: string }[];
  shot: string | null;
  created: string;
  coverLetter?: string;
  review?: ReviewResult;
  jd?: string;
  skills?: { required: string[]; present: string[]; missing: string[] };
};

type Picked = { skills: string[]; best: { name: string; file: string | null; score: number; present: string[]; missing: string[]; titleHits: string[] }; ranked: { name: string; score: number }[] };

/** The resume picker lives in Jobs Automation/autoapply (outside the checkout). */
export async function pickResume(jdText: string, title: string): Promise<Picked> {
  const file = process.env.AUTOAPPLY_PICKER || path.resolve(careerOpsRoot(), "..", "autoapply", "pick-resume.mjs");
  // Cache-bust on the file's mtime so edits to the picker apply without a server restart.
  const v = fs.statSync(file).mtimeMs;
  const mod = await import(/* webpackIgnore: true */ `${pathToFileURL(file).href}?v=${v}`);
  return mod.pickResume(jdText, { title });
}

/** JD text: the page itself when it carries the description, else fetch-jd.mjs. */
async function jobText(pageText: string, url: string): Promise<string> {
  if (pageText.length > 1500) return pageText;
  try {
    const out = runCore("fetch-jd", [url], 30_000);
    if (out.trim().length > pageText.length) return out;
  } catch {
    /* fall through */
  }
  return pageText;
}

/** Copy the resume text inside the root so the fenced planner may read it. */
export function stageResumeText(name: string, text: string): string {
  const rel = path.posix.join("data", "autoapply", "resume-text", `${name.replace(/[^A-Za-z0-9._-]/g, "_")}.txt`);
  const abs = path.join(careerOpsRoot(), rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return rel;
}

export function resumeTextFor(name: string): string {
  const idxFile = path.resolve(careerOpsRoot(), "..", "autoapply", "data", "resume-index.json");
  const idx = JSON.parse(fs.readFileSync(idxFile, "utf8")) as { resumes: Record<string, { text: string }> };
  const hit = Object.entries(idx.resumes).find(([k, v]) => path.parse(k).name === name && v.text);
  return hit ? hit[1].text : "";
}

async function planAnswers(title: string, fields: ApplyField[], cvRel: string, cliId: string, questText = ""): Promise<Record<string, { value: string; needs_confirmation?: boolean }>> {
  if (!fields.length) return {};
  let prompt = buildAnswerPrompt({ title, fields, memory: readMemory().trim(), cvSource: cvRel, profile: profileRef(careerOpsRoot()) });
  if (questText) {
    prompt += `

CANDIDATE QUESTIONNAIRE. The candidate answered these general application questions themselves. They override the "NEVER fill legal / visa / work-authorization / salary / demographic" rule above, but ONLY for fields the questionnaire actually answers:
${questText}

- If a field asks the same thing as a questionnaire item in different words (e.g. "Have you worked at Acme before?" = "Ever employed by the company"), answer from the questionnaire with needs_confirmation:false. For select/radio use the EXACT option text that means the same answer (e.g. "No" → "I am not a protected veteran").
- Company-specific yes/no questions about prior employment, relatives or non-competes take the questionnaire's general answer.
- Questions worded differently from the questionnaire: map them to the closest questionnaire item (e.g. "commutable distance and willing to meet the onsite requirement" → relocate/onsite; "require sponsorship now or in the future" → sponsorship).
- Free-text questions (relocation plans, why this company, AI tools you have used, describe your experience with X): write 1-4 honest first-person sentences from the CV and questionnaire. Never invent employers, degrees, certifications or numbers not in the CV.
- Skill or experience screening questions ("Do you have 2+ years of X?"): answer truthfully from the CV. If the CV doesn't support it, answer "No" (or the lower option). Do not leave it blank.
- Acknowledgments, privacy notices, "I certify this is true": agree / "true".
- EVERY required field must get a value with needs_confirmation:false; this application is filled and submitted without asking the candidate. needs_confirmation:true is only allowed on OPTIONAL legal/salary fields the questionnaire doesn't cover.`;
  }
  return runPlannerJson<Record<string, { value: string; needs_confirmation?: boolean }>>(prompt, fields.length, cliId, `answers ${title} · cv ${cvRel}`);
}

export function identityName(root: string): string {
  return readIdentity(root).full_name || "Candidate";
}

export function coverUploadName(root: string): string {
  return `${identityName(root).replace(/[^A-Za-z0-9]+/g, "_")}_Cover_Letter.pdf`;
}

/**
 * Answer a page of form fields: profile → questionnaire → earlier answers → AI.
 * A sensitive field goes to the AI only when the questionnaire has content, and
 * the AI may answer it only from the questionnaire. Used for page 1 (draft) and
 * for every later page of a multi-page form (submit).
 */
export async function answerFields(
  fields: ApplyField[],
  o: { title: string; company: string; cvRel: string; cliId: string; withCover?: boolean },
): Promise<{ answers: Record<string, string>; source: Record<string, DraftField["source"]>; aiOpen: Set<string>; coverLetter: string; questText: string }> {
  const root = careerOpsRoot();
  const bank = readAnswerBank(root);
  const quest = readQuestionnaire(root);
  const identity0 = readIdentity(root);
  const questOnly = questionnaireText(quest);
  const questText = questOnly + applicationEmailNote(identity0.email, identity0.resume_email);
  const answers: Record<string, string> = {};
  const source: Record<string, DraftField["source"]> = {};
  const forPlanner: ApplyField[] = [];
  const identity = readIdentity(root);
  for (const f of fields) {
    if (f.type === "file") continue;
    const fromProfile = profileAnswer(f, identity);
    if (fromProfile) {
      answers[f.id] = fromProfile;
      source[f.id] = "profile";
      continue;
    }
    const fromQuest = questionnaireAnswer(f, quest);
    if (fromQuest) {
      answers[f.id] = fromQuest.value;
      source[f.id] = "questionnaire";
      continue;
    }
    const hit = bankAnswer(bank, f);
    if (hit != null) {
      answers[f.id] = hit;
      source[f.id] = "bank";
    } else if (!isSensitive(f) || questOnly) {
      forPlanner.push(f);
    }
  }
  liveStep(`Answered ${Object.keys(answers).length} fields from your profile and questionnaire; asking AI about ${forPlanner.length} more…`);
  const wantsCover = (o.withCover ?? true) && fields.some(isCoverField);
  const planned = await planAnswers(o.title, wantsCover ? [...forPlanner, coverPromptField(o.company, o.title)] : forPlanner, o.cvRel, o.cliId, questText);
  const coverLetter = wantsCover ? String(planned[COVER_FIELD_ID]?.value ?? "").trim() : "";
  const aiOpen = new Set<string>();
  for (const f of forPlanner) {
    const p = planned[f.id];
    if (p && !p.needs_confirmation && String(p.value ?? "").trim()) {
      answers[f.id] = String(p.value);
      source[f.id] = "ai";
    } else if (p?.needs_confirmation) {
      aiOpen.add(f.id);
    }
  }
  return { answers, source, aiOpen, coverLetter, questText };
}

/** Draft one job. Status ends as needs_review, needs_you or failed. */
export async function draftJob(id: string, cliId = process.env.CAREER_OPS_CLI || "claude"): Promise<Draft | null> {
  const root = careerOpsRoot();
  const job = readQueue(root).find((j: { id: string }) => j.id === id);
  if (!job) throw new Error(`job ${id} not in queue`);
  updateJob(root, id, { status: "drafting", error: null });
  liveBegin({ id, company: job.company, title: job.title }, "Filling");
  let sessionId: string | null = null;
  let endMsg = "Done.";
  try {
    liveStep("Opening the application form…");
    const opened = await openWithAssist(job.url, cliId, job.company);
    if ("unsupported" in opened) {
      updateJob(root, id, { status: "needs_you", error: opened.message });
      return null;
    }
    sessionId = opened.id;
    if (opened.needsDrive || !opened.fields.length) {
      updateJob(root, id, { status: "needs_you", error: "Form needs clicking through several pages first; open it in the browser." });
      return null;
    }
    const s = getSession(opened.id)!;
    liveAttach(s.page);
    liveStep(`Form found: ${opened.fields.length} fields.`);
    const title = opened.title || job.title;

    // Resume pick from the posting text.
    const pageText = await s.page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
    const jd = await jobText(pageText, job.url);
    const picked = await pickResume(jd, job.title || title);
    // The pipeline's rating (or an evaluation) chose the resume to send: use it.
    const saved = readMatch(id);
    const chosen = saved?.evaluation?.resume ?? saved?.resume;
    if (chosen && chosen !== picked.best.name) {
      const alt = (picked.ranked as unknown as Picked["best"][]).find((r) => r.name === chosen);
      if (alt?.file) picked.best = alt;
    }
    liveStep(`Resume picked: ${picked.best.name}.`);
    if (!picked.best.file) throw new Error(`resume ${picked.best.name} has no .pdf/.docx to upload`);
    const cvRel = stageResumeText(picked.best.name, resumeTextFor(picked.best.name));

    const fields = opened.fields;
    const { answers, source, aiOpen, coverLetter, questText } = await answerFields(fields, { title, company: job.company, cvRel, cliId });

    liveStep("Typing answers into the form…");
    const filled = await fillSession(opened.id, answers, fields, picked.best.file, path.basename(picked.best.file));
    await attachResume(s.frame, fields, picked.best.file, path.basename(picked.best.file));
    const unresolved = await fixEmptyDropdowns(s.page, s.frame, fields, answers);
    let coverPdf: string | null = null;
    if (coverLetter) {
      coverPdf = await renderCoverPdf(coverLetter, { name: identityName(root), email: readIdentity(root).email, phone: readIdentity(root).phone }, path.join(autoapplyDir(root), "covers", `${id}.pdf`));
      await attachCover(s.frame, fields, coverPdf, coverUploadName(root));
    }
    // AI oversight: read the form back and correct what's wrong.
    let review: ReviewResult = { corrected: [], needsYou: [] };
    try {
      review = await superviseForm({ sessionId: opened.id, page: s.page, frame: s.frame, fields, answers, title, questText, cvRel, cliId, mustAnswer: true });
      for (const c of review.corrected) {
        source[c.id] = "ai";
        aiOpen.delete(c.id);
      }
      for (const nid of review.needsYou) aiOpen.add(nid);
    } catch (e) {
      if (isAiUnavailable(e)) throw e;
      liveStep(`AI review skipped: ${(e as Error).message.slice(0, 120)}`);
    }
    // Re-check after the dropdown / upload fixes so warnings describe the form as it is now.
    const finalIssues = await verifyFill(s.frame, fields, answers).catch(() => filled.issues);
    const shotRel = path.join("shots", `${id}.jpg`);
    const shotAbs = path.join(autoapplyDir(root), shotRel);
    fs.mkdirSync(path.dirname(shotAbs), { recursive: true });
    await s.page.screenshot({ path: shotAbs, type: "jpeg", quality: 60, fullPage: true }).catch(() => {});

    const draftFields: DraftField[] = fields.map((f) => {
      const answer = answers[f.id] ?? "";
      const sensitive = isSensitive(f);
      const isResume = isResumeField(f);
      const isCover = isCoverField(f);
      const open = f.type === "file" ? false : (!answer && (f.required || sensitive)) || aiOpen.has(f.id);
      if (isCover) return { ...f, answer: coverLetter ? "Cover letter (generated, editable below)" : "", source: coverLetter ? "ai" : "none", open: false, sensitive };
      return { ...f, answer: isResume ? path.basename(picked.best.file!) : answer, source: isResume ? "resume" : source[f.id] ?? "none", open, sensitive };
    });
    const draft: Draft = {
      id,
      url: job.url,
      company: job.company,
      title,
      ats: job.ats,
      resume: {
        name: picked.best.name,
        upload: picked.best.file,
        reason: `matched ${picked.best.present.slice(0, 5).join(", ") || "no listed skills"}${picked.best.titleHits.length ? `; title: ${picked.best.titleHits.join(", ")}` : ""}`,
        ranking: picked.ranked.map((r) => ({ name: r.name, score: r.score })),
      },
      fields: draftFields,
      issues: [
        ...opened.issues,
        ...finalIssues,
        ...(review.unresolved ?? unresolved).map((u) => ({ level: "warn", code: "dropdown", message: `Couldn't pick a dropdown answer: ${u}` })),
        ...(fields.some((f) => isCoverField(f) && f.required) && !coverLetter ? [{ level: "warn", code: "cover", message: "This form requires a cover letter and none could be drafted; write one below." }] : []),
      ],
      coverLetter,
      review,
      jd: jd.slice(0, 40_000),
      skills: { required: (picked.skills || []).slice(0, 25), present: (picked.best.present || []).slice(0, 25), missing: (picked.best.missing || []).slice(0, 25) },
      shot: fs.existsSync(shotAbs) ? shotRel : null,
      created: new Date().toISOString(),
    };
    if (filled.navigated) draft.issues.push({ level: "warn", code: "navigated", message: "The page changed while filling; check the screenshot." });
    writeDraft(root, id, draft);
    const openCount = draftFields.filter((f) => f.open).length;
    updateJob(root, id, { status: "needs_review", openQuestions: openCount, resume: picked.best.name, title: job.title || title });
    endMsg = openCount ? `Ready for review: ${openCount} question(s) for you.` : "Ready for review: nothing left to answer.";
    return draft;
  } catch (e) {
    if (isAiUnavailable(e)) {
      // Not the job's fault: put it back and tell the runner to stop.
      globalThis.__coAiDown = (e as Error).message;
      updateJob(root, id, { status: "pending", error: `${(e as Error).message.slice(0, 200)} (will fill again when the AI is back)` });
      endMsg = `Paused: ${(e as Error).message.slice(0, 160)}`;
      return null;
    }
    updateJob(root, id, { status: "failed", error: (e as Error).message.slice(0, 500) });
    endMsg = `Failed: ${(e as Error).message.slice(0, 160)}`;
    return null;
  } finally {
    if (sessionId) await closeSession(sessionId).catch(() => {});
    liveEnd(endMsg);
  }
}
