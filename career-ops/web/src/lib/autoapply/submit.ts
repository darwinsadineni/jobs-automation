/**
 * submit.ts: the auto-apply SUBMIT pass (local fork addition).
 *
 * LOCAL EXCEPTION to web/AGENTS.md rule 3 ("nothing is ever submitted
 * automatically"), made deliberately by the owner of this checkout on
 * 2026-11-11. It runs only from the review page's Confirm button for one draft
 * id, after the candidate has seen the draft and answered every open question.
 * The interactive Apply page and submit-guard.mjs are unchanged.
 *
 * Reopen the form, refill it from the confirmed draft, re-check required
 * fields, click the form's submit control once, and require a success signal.
 * Anything short of a clear success is `failed` and is NEVER retried
 * automatically, so a slow confirmation page cannot cause a double application.
 */
import fs from "node:fs";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { isAiUnavailable } from "./planner-json";
import { matchOne, readMatch } from "./matcher";
import { getSession, fillSession, closeSession, setApplyHeadless, extractCurrent } from "@/lib/apply/session";
setApplyHeadless(true);
import type { ApplyField } from "@/lib/apply/extract";
import { dismissConsent, verifyFill } from "@/lib/apply/diagnose";
import { openWithAssist } from "./open-assist";
import { waitForHuman } from "./human-check";
import { aiAssist, aiFindControl } from "./ai-assist";
import { setCheckbox } from "@/lib/apply/checkbox";
import { careerOpsRoot } from "@/lib/career-ops";
import { runCore } from "./core-scripts";
import { autoapplyDir, readDraft, readQueue, updateJob, normalizeQuestion } from "./store.mjs";
import { codeMailboxReady, waitForCode } from "./email";
import { answerFields, identityName, coverUploadName, pickResume, stageResumeText, resumeTextFor, type DraftField } from "./draft";
import { superviseForm } from "./supervise";
import { readQuestionnaire, questionnaireText } from "./questionnaire.mjs";
import { liveBegin, liveAttach, liveStep, liveEnd } from "./live";
import { isCoverField, renderCoverPdf, attachCover, attachResume } from "./cover";
import { fixEmptyDropdowns } from "./live-fill";
import { COMMON_SKILLS, resumeSkillList, skillsInText } from "./resume-skills.mjs";
import { readApplicationRecord, recordFromDraft, saveApplicationRecord, type ApplicationRecord, snapshotApplication, writeApplicationReport, finishApplicationRecord } from "./application-record";
import { readIdentity } from "./profile-answers.mjs";
import { applicationEmailNote } from "./application-email.mjs";

const CONSENT = /\b(i (have )?read|i agree|i consent|i accept|consent to|privacy|terms|gdpr|data protection|acknowledg|certify)\b/i;
export const SUCCESS = /(thank you for (applying|your (application|interest))|application (has been |was )?(submitted|received)|we('ve| have) received your application|successfully submitted|thanks for applying)/i;
const SUBMIT_TEXT = /^(submit( application| my application)?|apply( now)?|send application|complete application)$/i;

const nodeRun = (script: string, args: string[] = []) => runCore(script, args);

/** Map the saved draft's answers onto a freshly extracted form by label+type. */
export function remapAnswers(saved: DraftField[], fresh: ApplyField[]): { answers: Record<string, string>; unmatched: string[] } {
  const answers: Record<string, string> = {};
  const used = new Set<string>();
  const key = (f: { label: string; type: string }) => `${f.type}|${normalizeQuestion(f.label)}`;
  const byKey = new Map<string, DraftField[]>();
  for (const s of saved) {
    const k = key(s);
    byKey.set(k, [...(byKey.get(k) ?? []), s]);
  }
  const unmatched: string[] = [];
  for (const f of fresh) {
    const list = byKey.get(key(f));
    const hit = list?.find((s) => !used.has(s.id));
    if (hit) {
      used.add(hit.id);
      if (f.type !== "file" && hit.answer) answers[f.id] = hit.answer;
    } else if (f.required && f.type !== "file") {
      unmatched.push(f.label || f.id);
    }
  }
  return { answers, unmatched };
}

async function tickConfirmedConsents(frame: Frame, fresh: ApplyField[], answers: Record<string, string>) {
  for (const f of fresh) {
    if (f.type !== "checkbox" || !CONSENT.test(f.label || "")) continue;
    if (!["true", "yes", "1", "checked", "on"].includes((answers[f.id] || "").toLowerCase())) continue;
    const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
    await setCheckbox(frame, loc, true);
  }
}

/**
 * Location typeaheads (Greenhouse "Location (City)" and similar) only accept a
 * value picked from their suggestion list; typed text alone fails validation
 * ("Please enter your location"). Type the city, wait for suggestions, click
 * the one that starts with it. Never presses Enter.
 */
async function pickLocationSuggestions(page: Page, frame: Frame, fresh: ApplyField[], answers: Record<string, string>): Promise<string[]> {
  const problems: string[] = [];
  for (const f of fresh) {
    if (!f.combobox || !/\b(location|city)\b/i.test(f.label || "")) continue;
    const want = (answers[f.id] || "").trim();
    if (!want) continue;
    const city = want.split(",")[0].trim().toLowerCase();
    const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
    try {
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await loc.click();
      await loc.fill("").catch(() => {});
      await loc.pressSequentially(want.split(",")[0].trim(), { delay: 60 });
      const options = frame.locator('[role="option"], .select__option, [class*="option" i][id*="option" i]');
      let picked = false;
      for (let t = 0; t < 12 && !picked; t++) {
        await page.waitForTimeout(400);
        const texts = await options.allInnerTexts().catch(() => [] as string[]);
        const wantNorm = want.toLowerCase().replace(/\s+/g, " ");
        let idx = texts.findIndex((x) => x.toLowerCase().replace(/\s+/g, " ").startsWith(wantNorm));
        if (idx < 0) idx = texts.findIndex((x) => x.toLowerCase().trim().startsWith(city));
        if (idx >= 0) {
          await options.nth(idx).click();
          picked = true;
        }
      }
      if (!picked) {
        await page.keyboard.press("Escape").catch(() => {});
        problems.push(`${f.label}: no suggestion matched "${want}"`);
      }
    } catch (e) {
      problems.push(`${f.label}: ${(e as Error).message.slice(0, 80)}`);
    }
  }
  return problems;
}

/** Visible validation messages on the form, e.g. after a rejected submit. */
async function visibleErrors(page: Page): Promise<string[]> {
  const out = new Set<string>();
  for (const fr of page.frames()) {
    const texts = await fr
      .locator('[class*="error" i]:visible, [role="alert"]:visible, [aria-live="assertive"]:visible')
      .allInnerTexts()
      .catch(() => [] as string[]);
    for (const t of texts) {
      const s = t.replace(/\s+/g, " ").trim();
      if (s.length > 2 && s.length < 160) out.add(s);
    }
  }
  return [...out].slice(0, 6);
}

/**
 * Click a form button. A cookie banner or overlay that appears late can sit on
 * top of it (the click then waits and times out): clear banners first (least
 * access), and once more after a failed click before trying again.
 */
async function clickThrough(page: Page, el: { scrollIntoViewIfNeeded: () => Promise<void>; click: (o: { timeout: number }) => Promise<void>; innerText?: () => Promise<string> }) {
  for (const i of await dismissConsent(page)) liveStep(i.message);
  await el.scrollIntoViewIfNeeded().catch(() => {});
  try {
    await el.click({ timeout: 8_000 });
    return;
  } catch {
    const cleared = await dismissConsent(page);
    for (const i of cleared) liveStep(i.message);
    await page.keyboard.press("Escape").catch(() => {});
  }
  try {
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await el.click({ timeout: 5_000 });
    return;
  } catch {
    // Still blocked: a popup / overlay the rules don't know. Let the AI clear it.
    const name = ((await el.innerText?.().catch(() => "")) || "the button").trim().slice(0, 40);
    liveStep(`Something is covering "${name}"; AI is clearing it…`);
    await aiAssist(page, "unblock", { context: `Clicking "${name}" failed because something covers it or the page is blocked.`, maxSteps: 3 });
  }
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await el.click({ timeout: 10_000 });
}

// ── multi-page forms ─────────────────────────────────────────────────────────
const NEXT_TEXT = /^(next|next step|next page|continue|continue to .{1,30}|save (and|&) (continue|next)|proceed|review|review (my |your )?application|review (and|&) submit)$/i;

/** The visible "Next / Continue / Save and continue" control of a multi-page form. */
export async function findNext(frame: Frame) {
  const candidates = frame.locator('button, input[type="submit"], input[type="button"], a, [role="button"]');
  const n = await candidates.count();
  for (let i = 0; i < n; i++) {
    const el = candidates.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    if (await el.isDisabled().catch(() => false)) continue;
    const text = ((await el.innerText().catch(() => "")) || (await el.getAttribute("value").catch(() => "")) || (await el.getAttribute("aria-label").catch(() => "")) || "").replace(/\s+/g, " ").replace(/[›»→>]+$/, "").trim();
    if (NEXT_TEXT.test(text)) return el;
  }
  return null;
}

/** Drop our field tags everywhere, so a new page's fields get fresh, unique ones. */
export async function clearFieldTags(page: Page) {
  for (const fr of page.frames()) {
    await fr
      .evaluate(() => {
        for (const el of Array.from(document.querySelectorAll("[data-co-field], [data-co-option]"))) {
          el.removeAttribute("data-co-field");
          el.removeAttribute("data-co-option");
        }
      })
      .catch(() => {});
  }
}

const fieldSig = (fields: ApplyField[]) => fields.map((f) => `${f.type}|${normalizeQuestion(f.label)}`).sort().join("\n");

type PageResult = { advanced: boolean; fields: ApplyField[]; answers: Record<string, string>; errors: string[]; fatal?: string };

// ── email verification step inside a form (Walmart, Oracle Cloud, …) ─────────
const CODE_WORD = /\b(code|otp|passcode|one[- ]time|verification|pin)\b/i;
// Codes that are ordinary form answers, not an emailed one-time code.
const NOT_OTP = /zip|postal|post ?code|area code|country code|dial(ing)? code|phone code|promo|referral|discount|coupon|voucher|invite|source code|tax|naics|sic\b|job code|requisition|employee|campus|school|course|airport|currency|language|state code|county/i;
const isCodeField = (label: string) => CODE_WORD.test(label) && !NOT_OTP.test(label);
const CODE_BUTTON = /^(verify( code| email)?|confirm|continue|next|submit( code)?|sign in|log in)$/i;

/** The page asks for a code the site just emailed. */
async function isCodePage(frame: Frame, fields: ApplyField[]): Promise<boolean> {
  // A code step is short (the code box, maybe a resend link): a long page with a
  // "Zip Code" field is the address step, not a verification step.
  const inputs = fields.filter((f) => f.type !== "file");
  if (inputs.length <= 3 && inputs.some((f) => ["text", "number", "tel"].includes(f.type) && isCodeField(f.label || ""))) return true;
  if ((await frame.locator('input[maxlength="1"]:visible').count().catch(() => 0)) >= 4) return true;
  const text = await frame.locator("body").innerText({ timeout: 1500 }).catch(() => "");
  const asks = /(we('ve| have)? (just )?(sent|emailed)|enter|type) (a |the |your )?(\d+[- ]digit |\d+[- ]character )?(verification |security |one[- ]time |confirmation )?(code|pin|passcode)|confirm your (identity|email)|check your (email|inbox) for (a|the) code/i;
  return (CODE_PROMPT.test(text) || asks.test(text)) && fields.length <= 3;
}

async function findCodeButton(frame: Frame) {
  const cands = frame.locator('button, input[type="submit"], input[type="button"], [role="button"]');
  const n = await cands.count();
  for (let i = 0; i < n; i++) {
    const el = cands.nth(i);
    if (!(await el.isVisible().catch(() => false)) || (await el.isDisabled().catch(() => false))) continue;
    const text = ((await el.innerText().catch(() => "")) || (await el.getAttribute("value").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (CODE_BUTTON.test(text)) return el;
  }
  return null;
}

/** Read the emailed code (IMAP / signed-in Gmail), type it, and continue. */
async function passCodePage(page: Page, frame: Frame, fields: ApplyField[], since: number, company: string): Promise<string | null> {
  if (!codeMailboxReady()) return "Not submitted: the site emailed a verification code, and no mailbox is connected to read it. Connect your email on the Email login tab, then Retry. Nothing was sent.";
  liveStep(`${company} emailed a verification code; reading it from your email…`);
  const code = await waitForCode(since, company, 4 * 60_000);
  if (!code) return "Not submitted: no verification code arrived in your email within 4 minutes. Nothing was sent; Retry is safe.";
  liveStep("Code found; entering it…");
  const boxes = frame.locator('input[maxlength="1"]:visible');
  if ((await boxes.count()) >= code.length) {
    for (let i = 0; i < code.length; i++) await boxes.nth(i).fill(code[i]);
  } else {
    const f = fields.find((x) => isCodeField(x.label || "")) ?? fields.find((x) => ["text", "number", "tel"].includes(x.type));
    const el = f ? frame.locator(`[data-co-field="${f.id}"]`).first() : frame.locator('input[autocomplete="one-time-code"]:visible, input[name*="code" i]:visible, input[id*="code" i]:visible, input[name*="pin" i]:visible').first();
    await el.fill(code);
  }
  await page.waitForTimeout(500);
  const btn = await findCodeButton(frame);
  if (btn) await clickThrough(page, btn);
  else await page.keyboard.press("Enter").catch(() => {});
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return null;
}

/**
 * Click Next, read the page that appears and fill it: answers from the
 * profile / questionnaire / earlier answers / AI, the resume where asked, the
 * dropdowns. When the page did not change (the form refused: required fields,
 * validation), returns advanced:false with the visible errors and the current
 * page re-read so the caller can fix it and try again.
 */
async function goToNextPage(o: {
  sessionId: string;
  next: Awaited<ReturnType<typeof findNext>>;
  url: string;
  fields: ApplyField[];
  answers: Record<string, string>;
  draft: { title: string; company: string; coverLetter?: string; resume?: { name: string; upload: string } | null };
  cvRel: string;
  cliId: string;
  coverPdf: () => Promise<string | null>;
}): Promise<PageResult> {
  const s = getSession(o.sessionId)!;
  const clickedAt = Date.now();
  const beforeUrl = s.page.url();
  const beforeSig = fieldSig(o.fields);
  await clickThrough(s.page, o.next!);
  await s.page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
  await s.page.waitForTimeout(2500);
  // A new page can bring its own cookie banner: least access, before reading it.
  for (const i of await dismissConsent(s.page)) liveStep(i.message);
  await clearFieldTags(s.page);
  let { frame, form } = await extractCurrent(s.page, o.url);
  // A verification-code step (the site emailed a code): pass it, then read the page behind it.
  for (let k = 0; k < 2 && (await isCodePage(frame, form.fields)); k++) {
    const fatal = await passCodePage(s.page, frame, form.fields, clickedAt, o.draft.company);
    if (fatal) return { advanced: false, fields: form.fields, answers: {}, errors: [], fatal };
    for (const i of await dismissConsent(s.page)) liveStep(i.message);
    await clearFieldTags(s.page);
    ({ frame, form } = await extractCurrent(s.page, o.url));
  }
  s.frame = frame;
  s.fields = form.fields;
  liveAttach(s.page);
  const advanced = s.page.url() !== beforeUrl || fieldSig(form.fields) !== beforeSig;
  if (!advanced) {
    // Same page: carry the answers over to the re-read fields and report why.
    const saved = o.fields.map((f) => ({ ...f, answer: o.answers[f.id] ?? "" })) as DraftField[];
    return { advanced: false, fields: form.fields, answers: remapAnswers(saved, form.fields).answers, errors: await visibleErrors(s.page) };
  }
  if (!form.fields.length) return { advanced: true, fields: [], answers: {}, errors: [] };
  liveStep(`Next page: ${form.fields.length} field(s).`);
  const { answers } = await answerFields(form.fields, { title: o.draft.title, company: o.draft.company, cvRel: o.cvRel, cliId: o.cliId, withCover: false });
  const upload = o.draft.resume?.upload;
  await fillSession(o.sessionId, answers, form.fields, upload, upload ? path.basename(upload) : undefined);
  if (upload) await attachResume(frame, form.fields, upload, path.basename(upload)).catch(() => {});
  if (form.fields.some(isCoverField)) {
    const pdf = await o.coverPdf();
    if (pdf) await attachCover(frame, form.fields, pdf, coverUploadName(careerOpsRoot())).catch(() => {});
  }
  await pickLocationSuggestions(s.page, frame, form.fields, answers).catch(() => []);
  await fixEmptyDropdowns(s.page, frame, form.fields, answers).catch(() => []);
  await tickConfirmedConsents(frame, form.fields, answers);
  return { advanced: true, fields: form.fields, answers, errors: [] };
}

/** Find the single visible submit control of the application form. */
export async function findSubmit(frame: Frame) {
  const candidates = frame.locator('button, input[type="submit"], [role="button"]');
  const n = await candidates.count();
  let fallback = null;
  for (let i = n - 1; i >= 0; i--) {
    const el = candidates.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const text = ((await el.innerText().catch(() => "")) || (await el.getAttribute("value").catch(() => "")) || (await el.getAttribute("aria-label").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (SUBMIT_TEXT.test(text)) return el;
    if (!fallback && (await el.getAttribute("type").catch(() => null)) === "submit" && /submit|apply/i.test(text)) fallback = el;
  }
  return fallback;
}

export const CODE_PROMPT = /verification code (was|has been) sent|enter the \d+[- ]character code|confirm you('|’)re a human|security code/i;

export async function waitForOutcome(page: Page, startUrl: string): Promise<"success" | "code" | "timeout"> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    for (const fr of page.frames()) {
      const t = await fr.locator("body").innerText({ timeout: 1000 }).catch(() => "");
      if (SUCCESS.test(t)) return "success";
      if (CODE_PROMPT.test(t)) return "code";
    }
    const u = page.url();
    if (u !== startUrl && /(thank|confirm|success|submitted)/i.test(u)) return "success";
    await page.waitForTimeout(1000);
  }
  return "timeout";
}

// ── email verification code (Greenhouse "security code") ────────────
declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyCodeSessions: Map<string, { sessionId: string; timer: ReturnType<typeof setTimeout> }> | undefined;
}
const CODE_SESSIONS = (globalThis.__coAutoapplyCodeSessions ??= new Map());
const CODE_TTL_MS = 10 * 60_000;

function keepOpen(jobId: string, sessionId: string) {
  const timer = setTimeout(() => {
    CODE_SESSIONS.delete(jobId);
    closeSession(sessionId).catch(() => {});
    try {
      const root = careerOpsRoot();
      const j = readQueue(root).find((x: { id: string }) => x.id === jobId);
      if (j?.status === "needs_code") updateJob(root, jobId, { status: "failed", error: "Not submitted: the verification code was not entered in time. Submit again to get a new code." });
    } catch {
      /* ignore */
    }
  }, CODE_TTL_MS);
  CODE_SESSIONS.set(jobId, { sessionId, timer });
}

/** Type the emailed code into the still-open form and finish submitting. */
export async function enterCode(id: string, code: string): Promise<SubmitResult> {
  const root = careerOpsRoot();
  const job = readQueue(root).find((j: { id: string }) => j.id === id);
  const held = CODE_SESSIONS.get(id);
  const clean = String(code || "").replace(/\s+/g, "");
  if (!job || job.status !== "needs_code") return { ok: false, status: job?.status ?? "missing", message: "this job is not waiting for a code" };
  if (!held || !getSession(held.sessionId)) {
    updateJob(root, id, { status: "failed", error: "Not submitted: the form session expired. Submit again to get a new code." });
    return { ok: false, status: "failed", message: "session expired" };
  }
  if (!/^[A-Za-z0-9]{4,12}$/.test(clean)) return { ok: false, status: "needs_code", message: "That doesn't look like a code (letters/digits only)." };
  const s = getSession(held.sessionId)!;
  const shotDir = path.join(autoapplyDir(root), "shots");
  try {
    // The code is a row of one-character boxes (or one input) near "Security code".
    let frame = s.frame;
    for (const fr of s.page.frames()) {
      if (CODE_PROMPT.test(await fr.locator("body").innerText({ timeout: 1000 }).catch(() => ""))) frame = fr;
    }
    const boxes = frame.locator('input[maxlength="1"]:visible');
    const n = await boxes.count();
    if (n >= clean.length) {
      for (let i = 0; i < clean.length; i++) await boxes.nth(i).fill(clean[i]);
    } else {
      const single = frame.locator('input[autocomplete="one-time-code"]:visible, input[name*="code" i]:visible, input[id*="code" i]:visible').first();
      await single.fill(clean);
    }
    await s.page.waitForTimeout(500);
    const btn = await findSubmit(frame);
    if (!btn) throw new Error("submit button not found after entering the code");
    const startUrl = s.page.url();
    await btn.click({ timeout: 10_000 });
    const outcome = await waitForOutcome(s.page, startUrl);
    await s.page.screenshot({ path: path.join(shotDir, `${id}-after-submit.jpg`), type: "jpeg", quality: 60, fullPage: true }).catch(() => {});
    if (outcome !== "success") {
      const errs = await visibleErrors(s.page);
      // Still on the code step (wrong code): leave the session open for another try.
      if (errs.length) return { ok: false, status: "needs_code", message: `The form said: ${errs.join(" | ")}` };
      return { ok: false, status: "needs_code", message: "No confirmation yet. Check the code and try again." };
    }
    clearTimeout(held.timer);
    CODE_SESSIONS.delete(id);
    await closeSession(held.sessionId).catch(() => {});
    const draft = readDraft(root, id);
    let trackerNum: number | null = null;
    try {
      trackerNum = recordInTracker(job, draft?.resume?.name ?? "");
    } catch {
      /* recorded below without number */
    }
    updateJob(root, id, { status: "submitted", submittedAt: new Date().toISOString(), tracker: trackerNum, error: null });
    return { ok: true, status: "submitted", message: `submitted; tracker #${trackerNum}` };
  } catch (e) {
    return { ok: false, status: "needs_code", message: (e as Error).message.slice(0, 300) };
  }
}

/** Tracker row + full application report for a submitted application (also used by workday.ts). */
export function recordSubmitted(job: { id?: string; url: string; company: string; title: string }, resume: string, opts: { manual?: boolean } = {}): number | null {
  return recordInTracker(job, resume, opts);
}

function recordInTracker(job: { id?: string; url: string; company: string; title: string }, resume: string, opts: { manual?: boolean } = {}): number | null {
  const posting = job.id ? readMatch(job.id) : null;
  const ev = posting?.evaluation;
  const root = careerOpsRoot();
  const num = nodeRun("reserve-report-num").trim();
  try {
    const clean = (s: string) => String(s || "").replace(/[\t\r\n]+/g, " ").trim();
    const today = new Date().toISOString().slice(0, 10);
    const submittedAt = new Date().toISOString();
    const slug = clean(job.company).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "company";
    // Full record (job link, JD, skills, resume + its skills, every answer) as a
    // report linked from the tracker row.
    let reportRel: string | null = null;
    let rec = job.id ? readApplicationRecord(root, job.id) : null;
    if (rec) {
      rec = { ...rec, submittedAt, status: "submitted" };
      try {
        reportRel = writeApplicationReport(root, rec, num, today);
      } catch {
        reportRel = null;
      }
    }
    const dir = path.join(root, "batch", "tracker-additions");
    fs.mkdirSync(dir, { recursive: true });
    const header = ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes", "url"].join("\t");
    const skills = rec ? `skills ${rec.jobSkills.present.length}/${rec.jobSkills.present.length + rec.jobSkills.missing.length} on resume` : "";
    const row = [num, today, clean(job.company) || "?", clean(job.title), "Applied", ev ? `${ev.score.toFixed(1)}/5` : "N/A", "❌", reportRel ? `[${num}](${reportRel})` : "—", [opts.manual ? `applied manually${resume ? `; resume ${clean(resume)}` : ""}` : `autoapply; resume ${clean(resume)}`, skills, ev ? `${ev.verdict}: ${clean(ev.summary).slice(0, 160)}` : "", posting?.salary ? `pay ${clean(posting.salary)}` : "", rec ? `${rec.answers.length} answers saved in report` : ""].filter(Boolean).join("; "), job.url].join("\t");
    fs.writeFileSync(path.join(dir, `${num}-${slug}.tsv`), `${header}\n${row}\n`);
    const out = nodeRun("merge-tracker");
    const m = out.match(/Add #(\d+)/);
    const trackerNum = m ? Number(m[1]) : Number(num);
    if (job.id) finishApplicationRecord(root, job.id, { tracker: trackerNum, report: reportRel, submittedAt });
    try {
      nodeRun("followup-seed", [String(trackerNum), "--json"]);
    } catch {
      /* follow-ups are optional */
    }
    return trackerNum;
  } finally {
    try {
      nodeRun("reserve-report-num", ["--release", num]);
    } catch {
      /* stale sentinels are GC'd */
    }
  }
}

/** Old records: fetch a missing JD and extract the job's skills against the resume sent. */
async function completeRecord(root: string, rec: ApplicationRecord, job: { id: string; url: string; company: string; title: string; location?: string }): Promise<ApplicationRecord> {
  let next = rec;
  if (next.jd.length < 400) {
    try {
      const m = await matchOne({ id: job.id, url: job.url, company: job.company, title: job.title, location: job.location || "", postedAt: "" });
      if (m.jd.length > next.jd.length) next = { ...next, jd: m.jd, salary: next.salary || m.salary };
    } catch {
      /* posting gone; keep what we have */
    }
  }
  if (!next.jobSkills.required.length && next.jd.length >= 400) {
    try {
      const picked = await pickResume(next.jd, job.title);
      const sent = next.resume?.name ?? "";
      let present: string[];
      let missing: string[];
      if (!picked.skills.length) {
        // No recognizable requirements list: look for known skills (all resumes + common tools).
        const vocab = [...(next.resume?.ranking ?? []).flatMap((r) => resumeSkillList(resumeTextFor(r.name))), ...COMMON_SKILLS];
        picked.skills = skillsInText(next.jd, vocab);
        const text = resumeTextFor(sent);
        present = skillsInText(text, picked.skills);
        const have = new Set(present.map((x) => x.toLowerCase()));
        missing = picked.skills.filter((k) => !have.has(k.toLowerCase()));
      } else if (picked.best.name === sent) ({ present, missing } = picked.best);
      else {
        const text = resumeTextFor(sent).toLowerCase();
        present = picked.skills.filter((k) => text.includes(k.toLowerCase()));
        missing = picked.skills.filter((k) => !text.includes(k.toLowerCase()));
      }
      next = { ...next, jobSkills: { required: picked.skills, present, missing } };
    } catch {
      /* keep empty */
    }
  }
  if (next !== rec) saveApplicationRecord(root, next);
  return next;
}

/**
 * Applications sent before full records existed: build each record from the
 * saved draft, write its report and link it from the existing tracker row
 * (merge-tracker updates the row with the same # and company). dry = preview
 * the merge only and leave nothing behind.
 */
export async function backfillApplicationRecords(dry = false): Promise<{ done: string[]; skipped: string[]; merge: string }> {
  const root = careerOpsRoot();
  const jobs = readQueue(root).filter((j: { status: string; tracker?: number }) => j.status === "submitted" && Number(j.tracker) > 0);
  const done: string[] = [];
  const skipped: string[] = [];
  const written: string[] = [];
  const nums: string[] = [];
  const clean = (s: string) => String(s || "").replace(/[\t\r\n]+/g, " ").trim();
  const header = ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes", "url"].join("\t");
  const dir = path.join(root, "batch", "tracker-additions");
  fs.mkdirSync(dir, { recursive: true });
  let merge = "";
  try {
    for (const job of jobs) {
      const existing = readApplicationRecord(root, job.id);
      if (existing?.report) {
        // Rebuilt from the draft earlier (saved after the submit time): refresh
        // the report in place. Records captured at submit time are left alone.
        if (!dry && job.submittedAt && existing.savedAt > job.submittedAt) {
          const built = recordFromDraft(root, job);
          const fresh = built ? await completeRecord(root, built, job) : null;
          if (fresh) {
            const date = path.basename(existing.report).match(/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] ?? job.submittedAt.slice(0, 10);
            const num = path.basename(existing.report).split("-")[0];
            writeApplicationReport(root, { ...fresh, submittedAt: job.submittedAt }, num, date);
            finishApplicationRecord(root, job.id, { tracker: Number(job.tracker), report: existing.report, submittedAt: job.submittedAt });
            skipped.push(`${job.company}: report refreshed`);
            continue;
          }
        }
        skipped.push(`${job.company}: already has a report`);
        continue;
      }
      const base = existing ?? recordFromDraft(root, job);
      const rec = base ? await completeRecord(root, base, job) : null;
      if (!rec) {
        skipped.push(`${job.company}: no saved draft`);
        continue;
      }
      const num = nodeRun("reserve-report-num").trim();
      nums.push(num);
      const date = (job.submittedAt || rec.savedAt).slice(0, 10);
      const reportRel = writeApplicationReport(root, { ...rec, status: "submitted", submittedAt: job.submittedAt ?? rec.submittedAt }, num, date);
      written.push(path.join(root, reportRel));
      const ev = rec.evaluation;
      const skills = `skills ${rec.jobSkills.present.length}/${rec.jobSkills.present.length + rec.jobSkills.missing.length} on resume`;
      const row = [String(job.tracker), date, clean(job.company), clean(job.title), "Applied", ev ? `${ev.score.toFixed(1)}/5` : "N/A", "❌", `[${num}](${reportRel})`, [`autoapply; resume ${clean(rec.resume?.name ?? "")}`, skills, `${rec.answers.length} answers saved in report`].join("; "), job.url].join("\t");
      const slug = clean(job.company).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "company";
      const tsv = path.join(dir, `${num}-${slug}.tsv`);
      fs.writeFileSync(tsv, `${header}\n${row}\n`);
      written.push(tsv);
      if (!dry) finishApplicationRecord(root, job.id, { tracker: Number(job.tracker), report: reportRel, submittedAt: job.submittedAt ?? rec.submittedAt ?? new Date().toISOString() });
      done.push(`#${job.tracker} ${job.company} → ${reportRel}`);
    }
    if (done.length) merge = nodeRun("merge-tracker", dry ? ["--dry-run"] : []);
  } finally {
    if (dry) for (const f of written) fs.rmSync(f, { force: true });
    for (const n of nums) {
      try {
        nodeRun("reserve-report-num", ["--release", n]);
      } catch {
        /* stale sentinels are GC'd */
      }
    }
  }
  return { done, skipped, merge };
}

export type SubmitResult = { ok: boolean; status: string; message: string };

export async function submitJob(id: string, cliId = process.env.CAREER_OPS_CLI || "claude"): Promise<SubmitResult> {
  const root = careerOpsRoot();
  const job = readQueue(root).find((j: { id: string }) => j.id === id);
  if (!job) return { ok: false, status: "missing", message: "job not in queue" };
  if (job.status !== "confirmed") return { ok: false, status: job.status, message: `job is ${job.status}, not confirmed` };
  const draft = readDraft(root, id);
  if (!draft) return { ok: false, status: "failed", message: "no draft" };
  updateJob(root, id, { status: "submitting", error: null });
  liveBegin({ id, company: job.company, title: job.title }, "Submitting");
  let sessionId: string | null = null;
  let endMsg = "";
  const fail = (message: string): SubmitResult => {
    updateJob(root, id, { status: "failed", error: message });
    endMsg = message;
    return { ok: false, status: "failed", message };
  };
  try {
    liveStep("Reopening the application form…");
    const opened = await openWithAssist(job.url, cliId, job.company);
    if ("unsupported" in opened) return fail(opened.message);
    sessionId = opened.id;
    if (!opened.fields.length) return fail("form did not load on reopen");
    const s = getSession(opened.id)!;
    liveAttach(s.page);
    const { answers, unmatched } = remapAnswers(draft.fields, opened.fields);
    // Email fields always get the current application email (a draft saved
    // earlier may hold the resume's address).
    const appEmail = readIdentity(root).email;
    if (appEmail) for (const f of opened.fields) if (f.type === "email" || (/e-?mail/i.test(f.label || "") && f.type === "text" && !/opt|consent|subscribe|marketing/i.test(f.label || ""))) answers[f.id] = appEmail;
    if (unmatched.length) liveStep(`Form has new required field(s) since the draft; AI will answer: ${unmatched.slice(0, 4).join(", ")}`);

    liveStep("Filling your confirmed answers…");
    await fillSession(opened.id, answers, opened.fields, draft.resume?.upload, draft.resume ? path.basename(draft.resume.upload) : undefined);
    await tickConfirmedConsents(s.frame, opened.fields, answers);
    const locProblems = await pickLocationSuggestions(s.page, s.frame, opened.fields, answers);
    if (locProblems.length) liveStep(`Location picker needs another try: ${locProblems.join("; ").slice(0, 160)}`);
    if (draft.resume?.upload) await attachResume(s.frame, opened.fields, draft.resume.upload, path.basename(draft.resume.upload));
    const dropdownProblems = await fixEmptyDropdowns(s.page, s.frame, opened.fields, answers);
    if (dropdownProblems.length) liveStep(`Dropdowns for the AI to fix: ${dropdownProblems.join("; ").slice(0, 160)}`);
    const coverFields = opened.fields.filter(isCoverField);
    if (coverFields.length) {
      const text = String(draft.coverLetter || "").trim();
      if (text) {
        const pdf = await renderCoverPdf(text, { name: identityName(root), email: readIdentity(root).email, phone: readIdentity(root).phone }, path.join(autoapplyDir(root), "covers", `${id}.pdf`));
        await attachCover(s.frame, opened.fields, pdf, coverUploadName(root));
      } else if (coverFields.some((f) => f.required)) {
        return fail("Not submitted: this form requires a cover letter. Write one in the cover letter box on the card and submit again.");
      }
    }
    // AI oversight right before sending: read the real form back, answer every
    // required field from the questionnaire + resume, and fix whatever the form
    // rejects. Re-clicking is only done while the form is visibly still there
    // with validation errors (i.e. nothing was sent).
    const cvRel = draft.resume ? stageResumeText(draft.resume.name, resumeTextFor(draft.resume.name)) : "cv.md";
    const ident = readIdentity(root);
    const questText = questionnaireText(readQuestionnaire(root)) + applicationEmailNote(ident.email, ident.resume_email);
    const shotDir = path.join(autoapplyDir(root), "shots");
    fs.mkdirSync(shotDir, { recursive: true });
    let formErrors: string[] = [];
    let outcome: Awaited<ReturnType<typeof waitForOutcome>> = "timeout";
    // The form may have several pages: the current page's fields and answers,
    // and every page filled so far (for the application record).
    const MAX_PAGES = 12;
    let recoveries = 0;
    let submitClicked = false;
    let pageNo = 1;
    let stuck = 0;
    let curFields = opened.fields;
    let curAnswers = answers;
    const pages: { fields: ApplyField[]; answers: Record<string, string> }[] = [{ fields: curFields, answers: curAnswers }];
    const allPages = (): [ApplyField[], Record<string, string>] => {
      if (pages.length === 1) return [pages[0].fields, pages[0].answers];
      const f: ApplyField[] = [];
      const a: Record<string, string> = {};
      pages.forEach((p, i) => {
        for (const x of p.fields) f.push({ ...x, id: `p${i + 1}_${x.id}` });
        for (const [k, v] of Object.entries(p.answers)) a[`p${i + 1}_${k}`] = v;
      });
      return [f, a];
    };
    let coverMade: string | null = null;
    const coverPdf = async () => {
      const text = String(draft.coverLetter || "").trim();
      if (!text) return null;
      coverMade ??= await renderCoverPdf(text, { name: identityName(root), email: readIdentity(root).email, phone: readIdentity(root).phone }, path.join(autoapplyDir(root), "covers", `${id}.pdf`));
      return coverMade;
    };
    // One try per application (owner's choice): Submit is clicked once, and a
    // page that won't continue gets a single AI fix before the job is marked
    // failed. Failed jobs wait in Needs you (Retry / Applied manually).
    const MAX_TRIES = 1;
    const STUCK_LIMIT = 1;
    for (let attempt = 1; ; attempt++) {
      try {
      for (const i of await dismissConsent(s.page)) liveStep(i.message);
      if (curFields.length) try {
        await superviseForm({ sessionId: opened.id, page: s.page, frame: s.frame, fields: curFields, answers: curAnswers, title: draft.title, questText, cvRel, cliId, mustAnswer: true, formErrors });
        await pickLocationSuggestions(s.page, s.frame, curFields, curAnswers).catch(() => []);
        await tickConfirmedConsents(s.frame, curFields, curAnswers);
      } catch (e) {
        if (isAiUnavailable(e)) return fail(`Not submitted: ${(e as Error).message.slice(0, 200)}. Nothing was sent; submit again when the AI is back.`);
        liveStep(`AI review skipped: ${(e as Error).message.slice(0, 120)}`);
      }
      const issues = await verifyFill(s.frame, curFields, curAnswers);
      const blocking = issues.filter((i) => i.code === "required-empty" || i.code === "validation");
      if (blocking.length && attempt < MAX_TRIES) {
        formErrors = blocking.map((i) => i.message);
        liveStep(`Still ${blocking.length} problem(s) before submitting; AI is fixing them (try ${attempt + 1}/${MAX_TRIES})…`);
        continue;
      }
      // Multi-page form: no Submit on this page yet → Next, then fill the new page.
      // When the rules find neither, the AI finds the continue (or submit) button.
      let aiSubmit: Awaited<ReturnType<typeof aiFindControl>> = null;
      if (!(await findSubmit(s.frame))) {
        let next: Awaited<ReturnType<typeof findNext>> | Awaited<ReturnType<typeof aiFindControl>> = await findNext(s.frame);
        if (!next) {
          liveStep("No Next or Submit button found by the rules; asking AI…");
          next = await aiFindControl(s.page, "next", { cliId, context: `Page ${pageNo} of the application is filled.` }).catch((e) => {
            if (isAiUnavailable(e)) throw e;
            return null;
          });
          if (!next) aiSubmit = await aiFindControl(s.page, "submit", { cliId, context: `Page ${pageNo} of the application is filled and no continue button was found.` }).catch(() => null);
          if (!next && !aiSubmit && stuck < 1) {
            stuck++;
            await aiAssist(s.page, "unblock", { cliId, context: "Neither a Next/Continue nor a Submit button can be found; a popup may be hiding it." });
            attempt = 0;
            continue;
          }
        }
        if (next) {
          if (pageNo >= MAX_PAGES) return fail(`Not submitted: the form went past ${MAX_PAGES} pages without a Submit button. Nothing was sent.`);
          liveStep(`Page ${pageNo} filled; clicking ${((await next.innerText().catch(() => "")) || "Next").trim().slice(0, 30)}…`);
          const r = await goToNextPage({ sessionId: opened.id, next, url: job.url, fields: curFields, answers: curAnswers, draft: { title: draft.title, company: job.company, coverLetter: draft.coverLetter, resume: draft.resume }, cvRel, cliId, coverPdf });
          if (r.fatal) return fail(r.fatal);
          curFields = r.fields;
          curAnswers = r.answers;
          if (r.advanced) {
            pageNo++;
            pages.push({ fields: curFields, answers: curAnswers });
            stuck = 0;
            formErrors = [];
          } else {
            pages[pages.length - 1] = { fields: curFields, answers: curAnswers };
            if (++stuck >= STUCK_LIMIT) return fail(`Not submitted: page ${pageNo} would not continue: ${r.errors.join(" | ").slice(0, 200) || "no reason shown"}. Nothing was sent; Retry is safe.`);
            formErrors = r.errors.length ? r.errors : blocking.map((i) => i.message);
            if (!r.errors.length && !blocking.length) await aiAssist(s.page, "unblock", { cliId, context: `Clicking Next on page ${pageNo} did not move the form on and no error is shown; a popup may be in the way.` });
            liveStep(`Page ${pageNo} did not continue${r.errors.length ? `: ${r.errors.join(" | ").slice(0, 140)}` : ""}. AI is fixing it…`);
          }
          attempt = 0;
          continue;
        }
      }
      if (blocking.length) liveStep(`Submitting anyway; the form will say if something is still missing: ${blocking.map((i) => i.message).join(" ").slice(0, 160)}`);

      await s.page.screenshot({ path: path.join(shotDir, `${id}-before-submit.jpg`), type: "jpeg", quality: 60, fullPage: true }).catch(() => {});
      try {
        snapshotApplication(root, job, draft, ...allPages());
      } catch (e) {
        liveStep(`Could not save the application record: ${(e as Error).message.slice(0, 120)}`);
      }
      // A late cookie banner can cover the button: dismiss it (least access) first.
      for (const i of await dismissConsent(s.page)) liveStep(i.message);
      // "Verify you are human" box: the candidate ticks it in the Live view.
      if ((await waitForHuman(s.page, job.company)) === "timeout") return fail(`Not submitted: the form's "verify you are human" check was not passed. Nothing was sent; press Retry and tick it when asked, or apply by hand and press Applied manually.`);
      const btn = (await findSubmit(s.frame)) ?? aiSubmit ?? (await aiFindControl(s.page, "submit", { cliId }).catch(() => null));
      if (!btn) return fail("Not submitted: neither the rules nor the AI could find the submit button. Nothing was sent; open the form and submit by hand.");
      liveStep(attempt > 1 ? `Clicking Submit again (try ${attempt}/${MAX_TRIES})…` : "Clicking Submit…");
      const startUrl = s.page.url();
      submitClicked = true;
      await clickThrough(s.page, btn);
      // A picture challenge that opens on Submit holds the application until
      // it is passed (nothing is sent before): the candidate does it in the Live view.
      await s.page.waitForTimeout(1500);
      if ((await waitForHuman(s.page, job.company, { afterSubmit: true })) === "timeout") return fail(`Not submitted: the form's "verify you are human" check was not passed. Nothing was sent; press Retry and tick it when asked, or apply by hand and press Applied manually.`);
      outcome = await waitForOutcome(s.page, startUrl);
      await s.page.screenshot({ path: path.join(shotDir, `${id}-after-submit.jpg`), type: "jpeg", quality: 60, fullPage: true }).catch(() => {});
      if (outcome !== "timeout") break;
      // The form is still on screen with validation messages: the ATS refused
      // it, so nothing was sent and a corrected retry is safe.
      const errs = await visibleErrors(s.page);
      const formStillThere = await btn.isVisible().catch(() => false);
      if (!(errs.length && formStillThere)) return fail("clicked submit but saw no confirmation (CAPTCHA?). Check your email before retrying by hand; it will not be resubmitted automatically.");
      if (attempt >= MAX_TRIES) return fail(`Not submitted: the form rejected it: ${errs.join(" | ")}. Nothing was sent; Retry is safe, or apply by hand and press Applied manually.`);
      formErrors = errs;
      liveStep(`Form rejected it (nothing sent): ${errs.join(" | ").slice(0, 160)}. AI is fixing…`);
      await fixEmptyDropdowns(s.page, s.frame, curFields, curAnswers).catch(() => []);
      } catch (e) {
        // Unexpected error before Submit was clicked: the AI gets the form back on
        // track and the attempt is retried. After Submit was clicked, never: a
        // retry could send the application twice.
        if (submitClicked || isAiUnavailable(e) || ++recoveries > 0) throw e;
        const msg = (e as Error).message.split("\n")[0].slice(0, 160);
        liveStep(`Unexpected problem (${msg}); AI is recovering…`);
        await aiAssist(s.page, "recover", { cliId, context: `Error while filling page ${pageNo}: ${msg}`, maxSteps: 4 }).catch((er) => {
          if (isAiUnavailable(er)) throw er;
        });
        attempt = 0;
      }
    }
    if (outcome === "code") {
      // Greenhouse emailed a one-time code. Keep this browser session open so
      // the candidate can paste the code on the review card (enterCode below).
      keepOpen(id, opened.id);
      sessionId = null; // do not close in finally
      updateJob(root, id, { status: "needs_code", error: "The employer emailed you a verification code. Paste it on this card within 10 minutes to finish submitting." });
      endMsg = "Waiting for the emailed verification code.";
      return { ok: false, status: "needs_code", message: "verification code required" };
    }

    let trackerNum: number | null = null;
    try {
      trackerNum = recordInTracker(job, draft.resume?.name ?? "");
    } catch (e) {
      updateJob(root, id, { status: "submitted", submittedAt: new Date().toISOString(), error: `submitted, but tracker update failed: ${(e as Error).message}` });
      return { ok: true, status: "submitted", message: "submitted; tracker update failed" };
    }
    updateJob(root, id, { status: "submitted", submittedAt: new Date().toISOString(), tracker: trackerNum });
    endMsg = `Submitted. Tracker #${trackerNum}.`;
    return { ok: true, status: "submitted", message: `submitted; tracker #${trackerNum}` };
  } catch (e) {
    return fail((e as Error).message.slice(0, 500));
  } finally {
    if (sessionId) await closeSession(sessionId).catch(() => {});
    liveEnd(endMsg || undefined);
  }
}
