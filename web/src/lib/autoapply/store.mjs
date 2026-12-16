/**
 * store.mjs: on-disk state for the auto-apply flow (local fork addition).
 *
 * Everything lives under {careerOpsRoot}/data/autoapply/, which is user layer
 * (`data/*`) and so never touched by `update-system.mjs`:
 *
 *   queue.json             [{ id, url, company, title, ats, status, ... }]
 *   answer-bank.json       { [normalizedQuestion]: { question, value, updated } }
 *   drafts/{id}.json       fields, answers, open questions, resume, screenshot
 *   resume-text/{stem}.txt copy of the picked resume's text, inside the root so
 *                          the read-only planner may read it
 *
 * Plain .mjs (no @/ aliases, no playwright) so `node --test` can import it.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const STATUSES = ["pending", "drafting", "needs_review", "confirmed", "submitting", "needs_code", "submitted", "failed", "needs_you", "skipped"];

export function autoapplyDir(root) {
  return path.join(root, "data", "autoapply");
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw new Error(`autoapply: ${file} is unreadable (${e.message}); fix or move it, it was not overwritten`);
  }
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

/** Stable id for a posting URL (query string and trailing slash ignored). */
export function jobId(url) {
  let key = String(url).trim();
  try {
    const u = new URL(key);
    key = `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    /* keep raw */
  }
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
}

export function atsOf(url) {
  const h = (() => {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (h.includes("greenhouse")) return "greenhouse";
  if (h.includes("lever.co")) return "lever";
  if (h.includes("ashbyhq")) return "ashby";
  if (h.includes("myworkdayjobs") || h.includes("workday")) return "workday";
  return "other";
}

// ── queue ────────────────────────────────────────────────────────────

export function readQueue(root) {
  return readJson(path.join(autoapplyDir(root), "queue.json"), []);
}

export function writeQueue(root, q) {
  writeJsonAtomic(path.join(autoapplyDir(root), "queue.json"), q);
}

/** Add postings not already queued. Returns the number added. */
export function enqueue(root, jobs) {
  const q = readQueue(root);
  const seen = new Set(q.map((j) => j.id));
  let added = 0;
  for (const j of jobs) {
    const id = jobId(j.url);
    if (seen.has(id)) continue;
    seen.add(id);
    q.push({ id, url: j.url, company: j.company || "", title: j.title || "", location: j.location || "", ats: atsOf(j.url), status: "pending", added: new Date().toISOString() });
    added++;
  }
  writeQueue(root, q);
  return added;
}

export function updateJob(root, id, patch) {
  const q = readQueue(root);
  const j = q.find((x) => x.id === id);
  if (!j) throw new Error(`autoapply: job ${id} not in queue`);
  if (patch.status && !STATUSES.includes(patch.status)) throw new Error(`autoapply: bad status ${patch.status}`);
  Object.assign(j, patch, { updated: new Date().toISOString() });
  writeQueue(root, q);
  return j;
}

/** Parse `- [ ] url | company | title | location | posted: …` lines from pipeline.md. */
export function parsePipeline(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const m = line.match(/^- \[ \] (https?:\/\/\S+)(.*)$/);
    if (!m) continue;
    const parts = m[2].split("|").map((s) => s.trim()).filter(Boolean);
    const [company = "", title = "", location = ""] = parts.filter((p) => !p.startsWith("posted:"));
    out.push({ url: m[1], company, title, location });
  }
  return out;
}

// ── drafts ───────────────────────────────────────────────────────────

export function readDraft(root, id) {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("autoapply: bad draft id");
  return readJson(path.join(autoapplyDir(root), "drafts", `${id}.json`), null);
}

export function writeDraft(root, id, draft) {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("autoapply: bad draft id");
  writeJsonAtomic(path.join(autoapplyDir(root), "drafts", `${id}.json`), draft);
}

// ── answer bank ──────────────────────────────────────────────────────

/** Normalize a question label so small wording differences share an answer. */
export function normalizeQuestion(label) {
  return String(label || "")
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/\(.*?(required|optional).*?\)/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function readAnswerBank(root) {
  return readJson(path.join(autoapplyDir(root), "answer-bank.json"), {});
}

export function saveAnswers(root, entries) {
  const bank = readAnswerBank(root);
  for (const { question, value } of entries) {
    const k = normalizeQuestion(question);
    if (!k || value == null || String(value).trim() === "") continue;
    bank[k] = { question, value: String(value), updated: new Date().toISOString() };
  }
  writeJsonAtomic(path.join(autoapplyDir(root), "answer-bank.json"), bank);
}

/**
 * Look up a field in the bank. For select/radio fields the stored value must
 * match one of the field's options (case-insensitive), otherwise no hit.
 */
export function bankAnswer(bank, field) {
  const hit = bank[normalizeQuestion(field.label)];
  if (!hit) return null;
  if (field.options && field.options.length) {
    const opt = field.options.find((o) => o.toLowerCase() === hit.value.toLowerCase());
    return opt ?? null;
  }
  return hit.value;
}

// ── sensitive fields ─────────────────────────────────────────────────

// Questions that are never answered by AI: only the answer bank (i.e. the
// candidate's own earlier answer) or the candidate on the review page.
const SENSITIVE = /(sponsor|visa|authori[sz]ed|work permit|citizen|immigration|salary|compensation|pay expectation|desired pay|gender|race|ethnic|hispanic|latino|veteran|disab|sexual orientation|transgender|pronoun|criminal|convict|felony|background check|\bage\b|how old|date of birth|relocat|terms|privacy|consent|agree|acknowledg|certify|attest|signature)/i;

export function isSensitive(field) {
  return SENSITIVE.test(field.label || "");
}
