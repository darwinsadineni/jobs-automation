/**
 * supervise.ts: AI oversight of a filled form (local fork addition).
 *
 * Reads what every control ACTUALLY holds on the live page (the visible value
 * of a dropdown, the checked radio, the typed text), shows it to the AI next
 * to the candidate's questionnaire and resume, and applies only the
 * corrections it returns: empty required fields, wrong option picked, answer
 * contradicting the candidate's facts. Then re-picks dropdowns from the
 * form's real options. Never touches file inputs, never submits.
 */
import { setCheckbox } from "@/lib/apply/checkbox";
import type { Frame, Page } from "playwright-core";
import type { ApplyField } from "@/lib/apply/extract";
import { fillSession } from "@/lib/apply/session";
import { runPlannerJson } from "./planner-json";
import { fixEmptyDropdowns, harvestOptions, type AiPick } from "./live-fill";
import { normOption } from "./questionnaire.mjs";
import { liveStep } from "./live";

export type FieldState = { id: string; label: string; type: string; required: boolean; options?: string[]; current: string; error?: string; members?: { id: string; own: string; checked: boolean }[] };

/** Current value of every tagged control, read from the DOM. */
export async function readFormState(frame: Frame, fields: ApplyField[]): Promise<FieldState[]> {
  const meta = fields.filter((f) => f.type !== "file").map((f) => ({ id: f.id, type: f.type, combobox: !!f.combobox }));
  const values = await frame
    .evaluate((meta) => {
      const out: Record<string, { v: string; err: string; own?: string }> = {};
      const txt = (e: Element | null | undefined) => (e?.textContent || "").replace(/\s+/g, " ").trim();
      for (const m of meta) {
        const els = Array.from(document.querySelectorAll(`[data-co-field="${m.id}"]`)) as HTMLInputElement[];
        const el = els[0];
        if (!el) continue;
        let v = "";
        if (m.type === "checkbox") v = el.checked ? "checked" : "";
        else if (m.type === "radio") {
          const on = els.find((r) => r.checked);
          v = on ? txt(on.closest("label")) || on.value : "";
        } else if (m.combobox) {
          // Only a SELECTED option counts; typed search text is not an answer.
          let box: Element = el;
          while (box.parentElement && box.parentElement !== document.body && box.parentElement.querySelectorAll("input").length <= 1) box = box.parentElement;
          const single = box.querySelector('[class*="single-value" i], [class*="singleValue" i]');
          const multi = Array.from(box.querySelectorAll('[class*="multi-value__label" i]')).map((x) => txt(x));
          v = single ? txt(single) : multi.join(", ");
          if (!v && el.tagName === "SELECT") {
            const s = el as unknown as HTMLSelectElement;
            v = s.selectedIndex > 0 ? txt(s.options[s.selectedIndex]) : "";
          }
        } else if (el.tagName === "SELECT") {
          const s = el as unknown as HTMLSelectElement;
          v = s.selectedIndex >= 0 ? txt(s.options[s.selectedIndex]) : "";
          if (/^(select|choose|--|please select)/i.test(v)) v = "";
        } else v = el.value || "";
        // A visible validation message near the field.
        const wrap = el.closest(".field, .application-question, [class*='field' i], [class*='question' i]") || el.parentElement?.parentElement;
        const err = txt(wrap?.querySelector('[class*="error" i], [role="alert"]'));
        const own = m.type === "checkbox" ? txt((el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest("label")) : undefined;
        out[m.id] = { v, err: err.length < 160 ? err : "", own };
      }
      return out;
    }, meta)
    .catch(() => ({}) as Record<string, { v: string; err: string; own?: string }>);
  // Checkboxes sharing one question label are ONE multi-choice question
  // ("which agencies…": DoD | DHS | … | N/A): present them as a group whose
  // options are the boxes' own labels.
  const byLabel = new Map<string, ApplyField[]>();
  for (const f of fields) if (f.type === "checkbox") byLabel.set(f.label, [...(byLabel.get(f.label) || []), f]);
  const grouped = new Set<string>();
  const out: FieldState[] = [];
  for (const f of fields) {
    if (f.type === "file" || grouped.has(f.id)) continue;
    const group = f.type === "checkbox" ? byLabel.get(f.label)! : [];
    if (group.length > 1) {
      const members = group.map((g) => ({ id: g.id, own: values[g.id]?.own || g.id, checked: values[g.id]?.v === "checked" }));
      for (const g of group) grouped.add(g.id);
      out.push({ id: `group:${f.id}`, label: f.label, type: "checkbox-group", required: group.some((g) => g.required), options: members.map((m) => m.own), current: members.filter((m) => m.checked).map((m) => m.own).join(" | "), error: group.map((g) => values[g.id]?.err).find(Boolean) || undefined, members });
      continue;
    }
    out.push({ id: f.id, label: f.label, type: f.combobox ? "dropdown" : f.type, required: !!f.required, options: f.options?.length ? f.options.slice(0, 60) : undefined, current: values[f.id]?.v ?? "", error: values[f.id]?.err || undefined });
  }
  return out;
}

function reviewPrompt(title: string, state: FieldState[], questText: string, cvRel: string, intended: Record<string, string>, opts: { mustAnswer: boolean }): string {
  const rows = state
    .map((s) => `${s.id}\t${s.type}${s.required ? "*" : ""}\t${s.label}\tCURRENT=${JSON.stringify(s.current)}${intended[s.id] && intended[s.id] !== s.current ? `\tINTENDED=${JSON.stringify(intended[s.id])}` : ""}${s.error ? `\tFORM ERROR=${JSON.stringify(s.error)}` : ""}${s.options ? `\t[options: ${s.options.join(" | ")}]` : ""}`)
    .join("\n");
  return `You are reviewing a job application form for "${title}" that was filled automatically, BEFORE it is submitted on the candidate's behalf. Your job is to catch mistakes.

Read the candidate's resume at ${cvRel} and config/profile.yml. The candidate's own questionnaire answers (authoritative for personal, legal, visa, salary and demographic questions):
${questText || "(none)"}

FORM STATE (id ⇥ type(* = required) ⇥ label ⇥ current value ⇥ …):
${rows}

Return corrections ONLY for fields that are wrong or missing:
- a required field that is empty (EVERY required field must end up with a value; this application is submitted without the candidate being asked anything),
- a dropdown/radio whose current value does not match the candidate's facts or is a placeholder ("Select...", "Choose"),
- an answer that contradicts the questionnaire, profile or resume, or doesn't answer the question asked,
- a field with a FORM ERROR (fix it so the form accepts it).
For dropdown/select/radio you MUST give the EXACT text of one option from its options list, the one that truthfully fits the candidate (resume for education/experience, questionnaire for everything personal). A dropdown whose CURRENT is "" is unanswered even if INTENDED is set: answer it. If no options are listed it is a search list: give the exact name to search (e.g. the university from the resume).
For a checkbox give "true" to tick it. For a checkbox-group give the EXACT option text(s) of the boxes to tick, separated by " | " (e.g. "N/A" when the question doesn't apply to the candidate).

How to answer anything the questionnaire doesn't word exactly the same way:
- Map it to the closest questionnaire item (e.g. "commutable distance and willing to meet the onsite requirement" → relocate/onsite answers; "require sponsorship now or in the future" → sponsorship answer).
- Free-text questions (relocation plans, why this company, AI tools used, describe your experience with X): write 1-4 honest sentences in first person from the resume and questionnaire. Never invent employers, degrees, certifications or numbers that are not in the resume.
- Skill screening ("Do you have N+ years of X?", "Have you used Y?"): answer truthfully from the resume. If the resume doesn't support it, the honest answer is "No" (or the lower option): still answer, don't skip.
- Privacy notices, acknowledgments, "I certify the information is true", terms: agree/tick.
- Agency "authorize us to represent you": Yes.
- Optional demographic fields with no questionnaire answer: pick the "decline / prefer not to say" option if there is one.
${opts.mustAnswer ? 'Do NOT use needs_confirmation for required fields: always give your best truthful value.' : 'If a legal/visa/salary fact is truly not covered anywhere, set "needs_confirmation": true and value "".'}
Leave correct fields out entirely.

Output ONLY a JSON object: {"<field id>": {"value": "...", "needs_confirmation": false, "why": "short reason"}}. Output {} if everything is correct.`;
}

/** AI chooser for dropdowns the matcher couldn't place: picks the EXACT
 *  option from the form's own list, from the questionnaire and resume. */
export function makeAiPicker(title: string, questText: string, cvRel: string, cliId: string): AiPick {
  return async (items) => {
    const rows = items
      .map((i) => `${i.id}\t${i.label}\tINTENDED=${JSON.stringify(i.want)}\t${i.options.length ? `[options: ${i.options.join(" | ")}]` : "[search list: no options shown until you type]"}`)
      .join("\n");
    const prompt = `You are selecting dropdown answers on a job application for "${title}" on the candidate's behalf.
Read the candidate's resume at ${cvRel} and config/profile.yml. The candidate's own answers (authoritative):
${questText || "(none)"}

For each dropdown below, choose the option that truthfully answers the question for this candidate.
- If options are listed, return one of them EXACTLY as written (same spelling and punctuation).
- If it is a search list with no options shown, return the exact name to search for (e.g. the university name from the resume, the degree, the field of study).
- Questions about education (school, degree, discipline/major) come from the resume. Demographic questions come from the candidate's answers; if not covered, choose the "decline / prefer not to say" option.
- If nothing fits, choose "Other" (or the closest honest option).
Every dropdown must get an answer.

DROPDOWNS (id ⇥ question ⇥ intended answer ⇥ options):
${rows}

Output ONLY a JSON object: {"<id>": "<exact option text or search term>"}`;
    return runPlannerJson<Record<string, string>>(prompt, items.length, cliId, `dropdowns ${title}`);
  };
}

export type ReviewResult = { corrected: { id: string; label: string; from: string; to: string; why: string }[]; needsYou: string[]; unresolved?: string[] };

/** One review-and-correct pass. Mutates `answers` with the corrections. */
export async function superviseForm(opts: {
  sessionId: string;
  page: Page;
  frame: Frame;
  fields: ApplyField[];
  answers: Record<string, string>;
  title: string;
  questText: string;
  cvRel: string;
  cliId: string;
  /** Submit pass: every required field gets an answer, nothing is left for the candidate. */
  mustAnswer?: boolean;
  /** Messages the form showed after a rejected submit. */
  formErrors?: string[];
}): Promise<ReviewResult> {
  const { sessionId, page, frame, fields, answers, title, questText, cvRel, cliId } = opts;
  const mustAnswer = opts.mustAnswer ?? true;
  liveStep("Reading every dropdown's options…");
  await harvestOptions(page, frame, fields);
  liveStep("AI is checking every field on the form…");
  const state = await readFormState(frame, fields);
  const fixes = await runPlannerJson<Record<string, { value?: string; needs_confirmation?: boolean; why?: string }>>(reviewPrompt(title, state, questText, cvRel, answers, { mustAnswer }) + (opts.formErrors?.length ? `\n\nThe form REJECTED the last submit with these messages; fix every field they refer to:\n${opts.formErrors.map((e) => `- ${e}`).join("\n")}` : ""), state.length, cliId, `review ${title}`);
  const byId = new Map(state.map((s) => [s.id, s]));
  const corrected: ReviewResult["corrected"] = [];
  const needsYou: string[] = [];
  const apply: Record<string, string> = {};
  for (const [id, fix] of Object.entries(fixes || {})) {
    const s = byId.get(id);
    if (!s || !fix || typeof fix !== "object") continue;
    if (fix.needs_confirmation && !(mustAnswer && String(fix.value ?? "").trim())) {
      needsYou.push(id);
      continue;
    }
    const v = String(fix.value ?? "").trim();
    if (!v || v === s.current) continue;
    if (s.members) {
      const want = new Set(v.split(/\s*\|\s*/).map(normOption).filter(Boolean));
      for (const m of s.members) {
        const on = want.has(normOption(m.own));
        const box = frame.locator(`[data-co-field="${m.id}"]`).first();
        if (on !== !!m.checked) await setCheckbox(frame, box, on);
        answers[m.id] = on ? "true" : "";
      }
      corrected.push({ id, label: s.label, from: s.current, to: v, why: String(fix.why ?? "") });
      continue;
    }
    apply[id] = v;
    answers[id] = v;
    corrected.push({ id, label: s.label, from: s.current, to: v, why: String(fix.why ?? "") });
  }
  if (Object.keys(apply).length) {
    liveStep(`AI corrected ${corrected.length} field(s): ${corrected.map((c) => c.label.slice(0, 40)).join("; ")}`);
    await fillSession(sessionId, apply, fields);
  } else {
    liveStep("AI review: no text corrections needed.");
  }
  // Every dropdown: select the intended option from the form's real list; the
  // AI chooses for anything the matcher can't place.
  const left = await fixEmptyDropdowns(page, frame, fields, answers, makeAiPicker(title, questText, cvRel, cliId));
  if (left.length) liveStep(`Dropdowns still unselected: ${left.join("; ").slice(0, 200)}`);
  return { corrected, needsYou, unresolved: left };
}
