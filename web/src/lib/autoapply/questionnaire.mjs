/**
 * questionnaire.mjs: the candidate's ONE general application questionnaire
 * (local fork addition). Answered once on the Auto-apply page; every form is
 * filled from it. Stored in {root}/data/autoapply/questionnaire.json.
 *
 * Each question has regex matchers for the wordings forms commonly use, and an
 * `optionHints` list that maps the stored answer onto a form's own option text
 * ("No" → "I am not a protected veteran"). Anything a matcher misses is handed
 * to the AI planner together with the whole questionnaire.
 *
 * Plain .mjs so `node --test` can import it.
 */
import fs from "node:fs";
import path from "node:path";

const YN = ["Yes", "No"];

/** @type {{key:string, group:string, label:string, type:"text"|"select"|"textarea", options?:string[], help?:string, match:RegExp[], hints?:Record<string,RegExp>}[]} */
export const QUESTIONS = [
  // ── Contact & address
  { key: "street", group: "Contact & address", label: "Street address", type: "text", match: [/street address|address line 1|^(home |legal |mailing )?address\b/i] },
  { key: "city", group: "Contact & address", label: "City", type: "text", match: [/^(home |current )?city\b|provide home city/i] },
  { key: "state", group: "Contact & address", label: "State (2-letter, e.g. FL)", type: "text", match: [/^(home |current )?state\b|provide home state|state\/province/i], hints: { FL: /^(fl|florida)$/i } },
  { key: "zip", group: "Contact & address", label: "ZIP code", type: "text", match: [/zip|postal code/i] },
  { key: "current_location", group: "Contact & address", label: "Current location (City, State)", type: "text", match: [/where are you (currently )?(located|based)|current location|^location\b|location \(city\)/i] },

  // ── Work authorization
  { key: "sponsorship", group: "Work authorization", label: "Will you now or in the future need visa sponsorship?", type: "select", options: YN, match: [/sponsor/i] },
  { key: "authorized_us", group: "Work authorization", label: "Legally authorized to work in the US?", type: "select", options: YN, match: [/authori[sz]ed to work|right to work|eligible to work|work authori[sz]ation|legally (able|permitted) to work/i] },
  { key: "us_person", group: "Work authorization", label: "Are you a \"U.S. person\" (citizen, green card holder, asylee/refugee)?", type: "select", options: YN, match: [/u\.?s\.? person|export control/i, /\b(ITAR|EAR)\b/] },
  { key: "us_citizen", group: "Work authorization", label: "Are you a U.S. citizen?", type: "select", options: YN, match: [/u\.?s\.? citizen|citizen of the united states|proof of (u\.?s\.? )?citizenship/i] },
  { key: "clearance_held", group: "Work authorization", label: "Do you hold an active security clearance?", type: "select", options: ["No", "Public Trust", "Secret", "Top Secret"], match: [/(hold|have|possess|held|had).*clearance|current clearance|clearance (level|status)|active clearance/i] },
  { key: "clearance_willing", group: "Work authorization", label: "Able / willing to obtain a security clearance or Public Trust?", type: "select", options: YN, match: [/(obtain|able to meet|eligible for|willing to).*(clearance|public trust)|public trust/i] },

  // ── Work preferences
  { key: "salary_ok_posted", group: "Work preferences", label: "Comfortable with the salary range posted in the job description?", type: "select", options: YN, match: [/comfortable.*(salary|compensation|pay)|(salary|compensation|pay) range.*(posted|outlined|listed)|salary.*(outlined|posted|listed)|range.*(work|ok|acceptable) for you/i] },
  { key: "salary", group: "Work preferences", label: "Desired salary", type: "text", match: [/salary|compensation expectation|desired (pay|compensation)|expected (pay|compensation)|hourly rate/i] },
  { key: "notice_period", group: "Background", label: "Notice period at your current job", type: "text", match: [/notice period|how much notice/i] },
  { key: "start_date", group: "Work preferences", label: "Earliest start date / notice period", type: "text", match: [/start date|when can you start|able to start|start within|notice period|availability to start|earliest.*start/i] },
  { key: "relocation_plans", group: "Work preferences", label: "If a job is somewhere else: your relocation / commute plans and timeline", type: "textarea", match: [/(timeline|plans?).{0,60}relocat|relocat.{0,80}(timeline|plans?)|describe.{0,40}(relocat|commut)/i] },
  { key: "relocate", group: "Work preferences", label: "Willing to relocate?", type: "select", options: YN, match: [/relocat|commuting distance|not (currently )?(based|located) (in|near|within)/i] },
  { key: "onsite_ok", group: "Work preferences", label: "OK with hybrid / in-office days if required?", type: "select", options: YN, match: [/(days|in[- ]office|on[- ]?site|hybrid|office hub|flexwork|commute)/i] },

  // ── Background
  { key: "age18", group: "Background", label: "At least 18 years old?", type: "select", options: YN, match: [/18 years|at least 18|over 18|legal age/i] },
  { key: "noncompete", group: "Background", label: "Currently bound by a non-compete agreement?", type: "select", options: YN, match: [/non[- ]?compete|non[- ]?solicit/i] },
  { key: "gov_employee", group: "Background", label: "Ever worked for, or as a contractor to, the federal / US government?", type: "select", options: YN, match: [/federal government|government employee|public sector employee|(government|federal) (contract|agenc)|worked (for|with) (a |the )?(federal|government|u\.?s\.? government)|(dod|department of defense)|government official/i] },
  { key: "former_employee", group: "Background", label: "Ever employed by the company you're applying to? (usually No)", type: "select", options: YN, match: [/(ever|previously|former|formerly|now or have you ever) (been )?(employed|worked)|former .* employee|former employee|worked (for|at) .* before/i] },
  { key: "relatives", group: "Background", label: "Relatives working at the company? (usually No)", type: "select", options: YN, match: [/relative|family member|related to (anyone|an employee)/i] },
  { key: "felony", group: "Background", label: "Ever convicted of a felony / crime?", type: "select", options: YN, match: [/felony|convicted|criminal (record|conviction|offen[cs]e)|pleaded guilty/i] },
  { key: "background_check", group: "Background", label: "Willing to undergo a background check / provide education & employment proof?", type: "select", options: YN, match: [/background check|drug (test|screen)|documentation reflecting|verify (your )?(education|employment)/i] },
  { key: "sms_consent", group: "Background", label: "OK to receive text messages about your application?", type: "select", options: YN, match: [/text message|sms|receive.*(texts|messages)/i] },
  { key: "current_company", group: "Background", label: "Current employer", type: "text", match: [/current (company|employer)|present employer/i] },
  { key: "current_title", group: "Background", label: "Current job title", type: "text", match: [/current (job )?title|present (job )?title/i] },
  { key: "years_experience", group: "Background", label: "Years of relevant professional experience", type: "text", match: [/years of (professional |relevant |work )?experience|how many years/i] },
  { key: "highest_degree", group: "Background", label: "Highest degree", type: "select", options: ["Master's", "Bachelor's", "PhD", "Associate's", "High school"], match: [/highest (level of )?(degree|education)|education level/i], hints: { "Master's": /master/i, "Bachelor's": /bachelor/i } },
  { key: "how_heard", group: "Background", label: "How did you hear about the job?", type: "text", match: [/how did you (hear|find|learn)|where did you (hear|find|see)|source of (application|referral)|referr(al|ed) source/i], hints: { "Company website": /company (web)?site|careers? (page|site)|website|internet|online|job board/i } },

  // ── Voluntary self-identification (EEO)
  { key: "gender", group: "Voluntary self-identification", label: "Gender", type: "select", options: ["Male", "Female", "Non-binary", "Decline to answer"], match: [/^gender|gender identity|beyond the binary/i] },
  { key: "transgender", group: "Voluntary self-identification", label: "Do you identify as transgender?", type: "select", options: ["No", "Yes", "Decline to answer"], match: [/transgender/i] },
  { key: "orientation", group: "Voluntary self-identification", label: "Sexual orientation", type: "select", options: ["Heterosexual / straight", "Gay or lesbian", "Bisexual", "Decline to answer"], match: [/sexual orientation/i], hints: { "Heterosexual / straight": /hetero|straight/i } },
  { key: "race", group: "Voluntary self-identification", label: "Race / ethnicity", type: "select", options: ["Asian", "White", "Black or African American", "Hispanic or Latino", "Two or more races", "Decline to answer"], match: [/^race|ethnicit|racial/i] },
  { key: "hispanic", group: "Voluntary self-identification", label: "Hispanic or Latino?", type: "select", options: ["No", "Yes", "Decline to answer"], match: [/hispanic|latin[oax]/i] },
  { key: "military_spouse", group: "Voluntary self-identification", label: "Military spouse / partner of a veteran?", type: "select", options: ["No", "Yes", "Decline to answer"], match: [/military spouse|spouse or (domestic )?partner.*(veteran|military)/i] },
  // "No" = "I am not a veteran". Never an "I identify as a veteran, just not a
  // protected veteran" option: that one means the candidate IS a veteran.
  { key: "veteran", group: "Voluntary self-identification", label: "Protected veteran?", type: "select", options: ["No", "Yes", "Decline to answer"], match: [/veteran(?!.*spouse)(?!.*partner)/i], say: { No: "I am not a veteran (never choose an \"I identify as a veteran…\" option)" }, hints: { No: [/^i am not a veteran\b/i, /^i'?m not a veteran\b/i, /^no\b(?!.*identify as)/i, /^i am not a protected veteran\b/i, /^(?!.*identify as)(?!.*just not).*\bnot a (protected )?veteran\b/i], Yes: /^yes|i (identify as|am) (one or more|a protected)/i } },
  { key: "disability", group: "Voluntary self-identification", label: "Do you have a disability?", type: "select", options: ["No", "Yes", "Decline to answer"], match: [/disabilit/i], hints: { No: /^no\b|do not have a disability|don't have a disability/i, Yes: /^yes|have a disability/i } },

  // ── Reusable free text
  { key: "travel_ok", group: "Work preferences", label: "OK with occasional work travel?", type: "select", options: YN, match: [/willing to travel|travel (up to|requirement|\d+ ?%)|require(s)? travel/i] },
  { key: "employment_type_ok", group: "Work preferences", label: "Open to contract / contract-to-hire roles?", type: "select", options: YN, match: [/contract(-| to )hire|w2 contract|open to (a )?contract|1099/i] },
  { key: "shift_ok", group: "Work preferences", label: "OK with occasional evenings / weekends / on-call if needed?", type: "select", options: YN, match: [/weekends?|evenings?|on[- ]call|overtime|shifts?/i] },
  { key: "currently_employed", group: "Background", label: "Currently employed?", type: "select", options: YN, match: [/currently employed|are you (currently )?working/i] },
  { key: "previously_applied", group: "Background", label: "Applied to the same company before?", type: "select", options: YN, match: [/(previously|ever|already) applied|applied (here|to us|with us) before/i] },
  { key: "agency_authorize", group: "Background", label: "Let a recruiting agency represent you for the role it posted?", type: "select", options: YN, match: [/authori[sz]e .{0,40}to represent|represent you|right to represent/i] },
  { key: "drug_test_ok", group: "Background", label: "Willing to take a drug screening if required?", type: "select", options: YN, match: [/drug (test|screen)/i] },
  { key: "english", group: "Background", label: "English proficiency", type: "text", match: [/english (proficiency|level|fluen)|proficien.{0,20}english/i] },
  { key: "acknowledge", group: "Background", label: "Agree to privacy notices / acknowledgments / truthfulness statements on forms?", type: "select", options: YN, match: [/acknowledg|privacy (notice|policy)|i (certify|attest|confirm)|i have read|i agree|terms and conditions/i] },
  { key: "why_looking", group: "Short answers", label: "Why are you looking for a new position?", type: "textarea", match: [/why are you (looking|leaving|seeking)|reason for (leaving|looking|change)/i] },
];

const DECLINE = /decline|prefer not|not wish|don't wish|do not wish|choose not|rather not|not to (answer|disclose|say)/i;

export function questionnaireFile(root) {
  return path.join(root, "data", "autoapply", "questionnaire.json");
}

export function readQuestionnaire(root) {
  try {
    return JSON.parse(fs.readFileSync(questionnaireFile(root), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new Error(`autoapply: questionnaire.json is unreadable (${e.message}); fix or move it, it was not overwritten`);
  }
}

export function writeQuestionnaire(root, answers) {
  const clean = {};
  for (const q of QUESTIONS) {
    const v = answers?.[q.key];
    if (typeof v === "string" && v.trim()) clean[q.key] = v.trim();
  }
  const file = questionnaireFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(clean, null, 1));
  fs.renameSync(`${file}.tmp`, file);
  return clean;
}

/** Which question (if any) a form label asks. First matching question wins. */
export function questionFor(label) {
  const l = String(label || "");
  if (!l.trim()) return null;
  return QUESTIONS.find((q) => q.match.some((re) => re.test(l))) ?? null;
}

/** Map a stored answer onto a form's options. Null when nothing fits. */
/** Lower-case, straight quotes, single spaces: "Master’s  Degree" ≡ "master's degree". */
export function normOption(s) {
  return String(s ?? "").toLowerCase().replace(/[\u2018\u2019\u02bc`´]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").trim();
}

export function pickOption(options, value, q) {
  const v = String(value).trim();
  const lower = normOption(v);
  const norm = normOption;
  if (DECLINE.test(v)) return options.find((o) => DECLINE.test(o)) ?? null;
  const exact = options.find((o) => norm(o) === lower);
  if (exact) return exact;
  // Hints: one pattern, or several in order of preference.
  const hint = q?.hints?.[v];
  for (const re of hint ? (Array.isArray(hint) ? hint : [hint]) : []) {
    const h = options.find((o) => re.test(o.trim()));
    if (h) return h;
  }
  if (q?.key === "veteran" && lower === "no") return null; // never fall through to "…just not a protected veteran"
  if (lower === "yes" || lower === "no") {
    const yn = options.find((o) => new RegExp(`^${lower}\\b`, "i").test(o.trim()));
    if (yn) return yn;
  }
  const direct = options.find((o) => norm(o).startsWith(lower)) ?? options.find((o) => new RegExp(`\\b${lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(o));
  if (direct) return direct;
  // "How did you hear" lists vary per employer: fall back through the closest
  // honest equivalents, ending at "Other".
  if (q?.key === "how_heard") {
    for (const re of [/company (web)?site|careers? (page|site)|our website/i, /website|online|internet|web search|google/i, /job (board|site|posting)|indeed|glassdoor|ziprecruiter/i, /^other\b/i]) {
      const o = options.find((x) => re.test(x));
      if (o) return o;
    }
  }
  return null;
}

/**
 * Answer a form field from the questionnaire. Returns { value, key } or null.
 * @param {{label:string,type:string,options?:string[]}} field
 * @param {Record<string,string>} answers
 */
export function questionnaireAnswer(field, answers) {
  if (field.type === "file") return null;
  const q = questionFor(field.label);
  if (!q) return null;
  // A yes/no answer does not fit a free-text "explain your plans" box; let the AI write that one.
  if (q.type === "select" && field.type === "textarea") return null;
  const v = answers?.[q.key];
  if (!v) return null;
  if (field.type === "checkbox") {
    return /^(yes|true)$/i.test(v) ? { value: "true", key: q.key } : null;
  }
  if (field.options && field.options.length) {
    const opt = pickOption(field.options, v, q);
    return opt ? { value: opt, key: q.key } : null;
  }
  return { value: v, key: q.key };
}

/** Plain-text questionnaire for the AI planner prompt. */
export function questionnaireText(answers) {
  return QUESTIONS.filter((q) => answers?.[q.key]).map((q) => `- ${q.label} → ${q.say?.[answers[q.key]] ?? answers[q.key]}`).join("\n");
}

/**
 * Fill open/empty fields of every draft still awaiting review from the
 * questionnaire. No browser needed: submit reopens the form and fills these.
 * `io` = { readQueue, writeDraft, readDraft, updateJob } from store.mjs.
 * @returns {number} fields filled
 */
export function applyToDrafts(root, answers, io) {
  let filled = 0;
  for (const job of io.readQueue(root)) {
    const retryable = job.status === "needs_review" || (job.status === "failed" && !/clicked submit/.test(job.error || ""));
    if (!retryable) continue;
    const draft = io.readDraft(root, job.id);
    if (!draft) continue;
    for (const f of draft.fields) {
      if (f.type === "file") continue;
      // Re-sync answers that came from the questionnaire (so edits propagate);
      // leave anything the candidate typed on the card itself alone.
      if (f.answer && !f.open && f.source !== "questionnaire") continue;
      const hit = questionnaireAnswer(f, answers);
      if (!hit) continue;
      f.answer = hit.value;
      f.source = "questionnaire";
      f.open = false;
      filled++;
    }
    io.writeDraft(root, job.id, draft);
    const open = draft.fields.filter((f) => f.type !== "file" && (f.open || (f.required && !f.answer))).length;
    io.updateJob(root, job.id, { openQuestions: open });
  }
  return filled;
}

/** Keys still unanswered (shown as a banner on the page). */
export function missingKeys(answers) {
  return QUESTIONS.filter((q) => !answers?.[q.key]).map((q) => q.key);
}
