// Auto-apply API (local fork addition). One route, action-dispatched.
//   GET                          queue + drafts for the review page
//   POST {action:"enqueue"}      add pending postings from data/pipeline.md
//   POST {action:"draft-next"}   draft the next pending job (one per call)
//   POST {action:"draft", id}    queue a (re)fill of one job (auto-submits if clean and auto-submit is on)
//   POST {action:"save", id, answers, saveToBank, resume}   store review edits
//   POST {action:"confirm", id}  save + queue a submit
//   POST {action:"settings", autoSubmit}  toggle auto-submit · {action:"dequeue", id}
//   POST {action:"skip", id}     drop from the queue
//   POST {action:"retry", id}    put a failed/needs_you job back to pending
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { readJsonObject } from "@/lib/json-body";
import {
  readQueue, enqueue, updateJob, readDraft, writeDraft, saveAnswers, parsePipeline, jobId,
} from "@/lib/autoapply/store.mjs";
import { type DraftField } from "@/lib/autoapply/draft";
import { QUESTIONS, readQuestionnaire, writeQuestionnaire, applyToDrafts, missingKeys } from "@/lib/autoapply/questionnaire.mjs";
import { backfillApplicationRecords, enterCode, recordSubmitted } from "@/lib/autoapply/submit";
import { startRunAll, stopRunAll, runnerState, enqueueTask, dequeueTask, writeSettings } from "@/lib/autoapply/runner";
import { dismiss, listMatches, matcherState, startMatching } from "@/lib/autoapply/matcher";
import { scanState, startScans, stopScans } from "@/lib/autoapply/scans";
import { liveStatus } from "@/lib/autoapply/live";
import { autopilotState, ensureAutopilotTimer, runAutopilot, updateAutopilot } from "@/lib/autoapply/autopilot";
import { matchOne, newPostings, readMatch } from "@/lib/autoapply/matcher";
import { companyFromUrl, pageJobInfo } from "@/lib/autoapply/page-jd";
import { connectEmail, disconnectEmail, emailStatus, findVerification } from "@/lib/autoapply/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

declare global {
  // eslint-disable-next-line no-var
  var __coAutoapplyBusy: string | null | undefined;
}

ensureAutopilotTimer();

/** Every job the pipeline knows, newest first, with its rating (no JD text). */
function pipelineRows(root: string) {
  const rows: Record<string, unknown>[] = [];
  const brief = (id: string) => {
    const m = readMatch(id);
    return m ? { resume: m.resume, score: m.score, present: m.present.slice(0, 8), missing: m.missing.slice(0, 5), salary: m.salary, postedAt: m.postedAt, hasJd: m.jd.length >= 400 } : null;
  };
  for (const j of readQueue(root)) rows.push({ ...j, match: brief(j.id) });
  for (const p of newPostings()) rows.push({ id: p.id, url: p.url, company: p.company, title: p.title, location: p.location, ats: "", status: "new", added: null, match: brief(p.id), postedAt: p.postedAt });
  return rows.sort((a, b) => String(b.updated || b.added || b.postedAt || "").localeCompare(String(a.updated || a.added || a.postedAt || "")));
}

export async function GET() {
  const root = careerOpsRoot();
  const queue = readQueue(root);
  const drafts: Record<string, unknown> = {};
  for (const j of queue) {
    if (["needs_review", "confirmed", "submitting", "needs_code", "submitted", "failed"].includes(j.status)) {
      const d = readDraft(root, j.id);
      if (d) drafts[j.id] = d;
    }
  }
  const resumesIdx = path.resolve(root, "..", "autoapply", "data", "resume-index.json");
  let resumes: string[] = [];
  try {
    resumes = [...new Set(Object.keys(JSON.parse(fs.readFileSync(resumesIdx, "utf8")).resumes).map((k) => path.parse(k).name))];
  } catch {
    /* index not built yet */
  }
  const questionnaire = readQuestionnaire(root);
  const schema = QUESTIONS.map(({ key, group, label, type, options }) => ({ key, group, label, type, options }));
  // New postings with their best resume and skills (JD text left out of the list).
  const matches = listMatches().map((p) => ({ ...p, match: p.match ? { ...p.match, jd: undefined, hasJd: !!p.match.jd } : null }));
  // Rate anything new in the background (cheap no-op when all are rated).
  const matcher = matcherState();
  if (!matcher.running && matches.some((m) => !m.match)) startMatching();
  return Response.json({ autopilot: autopilotState(), pipeline: pipelineRows(root), queue, drafts, resumes, questionnaire, schema, missing: missingKeys(questionnaire), runner: runnerState(), busy: globalThis.__coAutoapplyBusy ?? null, matches, matcher: matcherState(), scans: scanState(), email: emailStatus(), human: liveStatus().human });
}

type Body = { ids?: string[]; url?: string; dry?: boolean; email?: string; password?: string; host?: string; force?: boolean; action?: string; code?: string; coverLetter?: string; questionnaire?: Record<string, string>; id?: string; answers?: Record<string, string>; saveToBank?: boolean; resume?: string };

export async function POST(req: Request) {
  const body = await readJsonObject<Body>(req);
  if (!body || typeof body.action !== "string") return Response.json({ error: "bad json" }, { status: 400 });
  const root = careerOpsRoot();
  const id = typeof body.id === "string" && /^[0-9a-f]{12}$/.test(body.id) ? body.id : null;

  switch (body.action) {
    case "questionnaire": {
      const saved = writeQuestionnaire(root, body.questionnaire && typeof body.questionnaire === "object" ? body.questionnaire : {});
      const filled = applyToDrafts(root, saved, { readQueue, readDraft, writeDraft, updateJob });
      return Response.json({ ok: true, filled, missing: missingKeys(saved) });
    }
    case "applied-manually": {
      // The candidate applied on the employer's site themselves: mark it sent
      // and add it to the Tracker (once).
      const id = String((body as Body & { id?: unknown }).id || "");
      const j = readQueue(root).find((x: { id: string }) => x.id === id);
      if (!j) return Response.json({ error: "unknown job" }, { status: 404 });
      if (j.status === "submitted" || j.tracker) return Response.json({ error: "already in the Tracker" }, { status: 400 });
      const draft = readDraft(root, id);
      const tracker = recordSubmitted({ id, url: j.url, company: j.company, title: j.title }, draft?.resume?.name ?? j.resume ?? "", { manual: true });
      updateJob(root, id, { status: "submitted", submittedAt: new Date().toISOString(), error: null, manual: true, ...(tracker ? { tracker } : {}) });
      return Response.json({ ok: true, tracker });
    }
    case "scan-stop":
      return Response.json({ stopped: stopScans() });
    case "autopilot-run":
      if (autopilotState().running) return Response.json({ started: false, reason: "already running" });
      void runAutopilot("manual");
      return Response.json({ started: true });
    case "autopilot-settings": {
      const b = body as Body & { enabled?: boolean; continuous?: boolean; sinceDays?: number; everyHours?: number; minMatch?: number; autoApply?: boolean };
      return Response.json(updateAutopilot({ enabled: b.enabled, continuous: b.continuous, sinceDays: b.sinceDays as 1 | 3 | 7 | 14, everyHours: b.everyHours, minMatch: b.minMatch, autoApply: b.autoApply }));
    }
    case "apply-now": {
      // One job straight to fill + submit (from the pipeline list).
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      let j = readQueue(root).find((x: { id: string }) => x.id === id);
      if (!j) {
        const p = newPostings().find((x) => x.id === id);
        if (!p) return Response.json({ error: "unknown job" }, { status: 404 });
        enqueue(root, [{ url: p.url, company: p.company, title: p.title, location: p.location }]);
        j = readQueue(root).find((x: { id: string }) => x.id === id);
      }
      if (!j) return Response.json({ error: "unknown job" }, { status: 404 });
      // Already filled and waiting for review: submit it.
      if (j.status === "needs_review") return Response.json({ ok: true, queued: enqueueTask(id, "submit").position });
      if (["failed", "skipped", "needs_you"].includes(j.status)) {
        if (j.submittedAt || /clicked submit/.test(j.error || "")) return Response.json({ error: "submit was already clicked for this job; check your email first" }, { status: 400 });
        updateJob(root, id, { status: "pending", error: null });
      }
      return Response.json({ ok: true, queued: enqueueTask(id, "fill").position });
    }
    case "scan-now": {
      const d = Number((body as Body & { sinceDays?: unknown }).sinceDays);
      return Response.json(startScans([1, 3, 7, 14].includes(d) ? d : undefined));
    }
    case "match-now":
      return Response.json(startMatching(!!body.force));
    case "add-matches": {
      // Selected postings → auto-apply queue → fill (and auto-submit when clean).
      const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
      const picked = listMatches().filter((m) => ids.has(m.id));
      enqueue(root, picked.map((m) => ({ url: m.url, company: m.company, title: m.title, location: m.location })));
      const queued = picked.filter((m) => readQueue(root).some((j: { id: string }) => j.id === m.id)).map((m) => enqueueTask(m.id, "fill"));
      return Response.json({ ok: true, added: picked.length, queued: queued.length, workday: 0 });
    }
    case "add-link": {
      // A pasted job link → read the posting → Jobs for evaluation (AI evaluation queued).
      const url = String(body.url || "").trim();
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        return Response.json({ error: "That isn't a link. Paste the full address, starting with https://" }, { status: 400 });
      }
      if (!/^https?:$/.test(u.protocol)) return Response.json({ error: "Only http(s) links." }, { status: 400 });
      if (/(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|wellfound|dice)\.com$/i.test(u.hostname))
        return Response.json({ error: "That's a job site listing. Open it, click through to the employer's own application page (Greenhouse, Lever, Workday, company careers site) and paste that link." }, { status: 400 });
      const jid = jobId(url);
      const existing = readQueue(root).find((x: { id: string }) => x.id === jid);
      if (existing) {
        if (existing.status === "submitted") return Response.json({ error: `Already applied to ${existing.company}${existing.tracker ? ` (tracker #${existing.tracker})` : ""}.` }, { status: 409 });
        if (existing.status !== "pending" && existing.status !== "skipped") return Response.json({ error: `${existing.company} is already in Auto apply (${existing.status}).` }, { status: 409 });
        if (existing.status === "skipped") updateJob(root, jid, { status: "pending", error: null });
        enqueueTask(jid, "evaluate");
        return Response.json({ ok: true, company: existing.company, title: existing.title, again: true });
      }
      const info = await pageJobInfo(url).catch(() => null);
      const company = info?.company || companyFromUrl(url) || u.hostname;
      const title = info?.title || "Job posting";
      enqueue(root, [{ url, company, title, location: info?.location || "" }]);
      try {
        await matchOne({ id: jid, url, company, title, location: info?.location || "", postedAt: "" });
      } catch {
        /* evaluation re-reads the posting */
      }
      enqueueTask(jid, "evaluate");
      return Response.json({ ok: true, company, title, hasJd: (info?.text.length ?? 0) > 400 || (readMatch(jid)?.jd.length ?? 0) > 400 });
    }
    case "evaluate-matches": {
      // Selected postings → AI evaluation against the best-fit resumes → fill +
      // submit with the chosen resume when the score reaches the minimum → tracker.
      const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
      const picked = listMatches().filter((m) => ids.has(m.id));
      enqueue(root, picked.map((m) => ({ url: m.url, company: m.company, title: m.title, location: m.location })));
      const q = readQueue(root);
      let queued = 0;
      let workday = 0;
      for (const m of picked) {
        const j = q.find((x: { id: string; ats: string }) => x.id === m.id);
        if (!j) continue;
        if (j.ats === "workday") workday++;
        enqueueTask(m.id, "evaluate");
        queued++;
      }
      return Response.json({ ok: true, added: picked.length, queued, workday });
    }
    case "evaluate": {
      // (Re-)evaluate one job already in the auto-apply list.
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      const j = readQueue(root).find((x: { id: string }) => x.id === id);
      if (!j) return Response.json({ error: "not in queue" }, { status: 404 });
      if (j.status === "submitted") return Response.json({ error: "already submitted" }, { status: 400 });
      return Response.json({ ok: true, queued: enqueueTask(id, "evaluate").position });
    }
    case "apply-many": {
      // "Jobs for evaluation": apply to the selected rated jobs.
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => /^[0-9a-f]{12}$/.test(x)) : [];
      const fresh = newPostings();
      let queued = 0;
      let manual = 0;
      for (const jid of ids) {
        let j = readQueue(root).find((x: { id: string }) => x.id === jid);
        if (!j) {
          const p = fresh.find((x) => x.id === jid);
          if (!p) continue;
          enqueue(root, [{ url: p.url, company: p.company, title: p.title, location: p.location }]);
          j = readQueue(root).find((x: { id: string }) => x.id === jid);
        }
        if (!j || j.status === "submitted" || j.submittedAt || /clicked submit/.test(j.error || "")) continue;
        if (j.status === "needs_review") enqueueTask(jid, "submit");
        else {
          if (j.status !== "pending") updateJob(root, jid, { status: "pending", error: null });
          enqueueTask(jid, "fill");
        }
        queued++;
      }
      return Response.json({ ok: true, queued, manual });
    }
    case "records-backfill":
      try {
        return Response.json({ ok: true, ...(await backfillApplicationRecords(body.dry === true)) });
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 500 });
      }
    case "dismiss-matches":
      dismiss(Array.isArray(body.ids) ? body.ids : []);
      return Response.json({ ok: true });
    case "email-connect":
      try {
        return Response.json(await connectEmail(String(body.email || ""), String(body.password || ""), body.host ? String(body.host) : undefined));
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 });
      }
    case "email-disconnect":
      disconnectEmail();
      return Response.json(emailStatus());
    case "email-test":
      try {
        const f = await findVerification(Date.now() - 3 * 86_400_000);
        return Response.json({ ok: true, latest: f });
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 400 });
      }
    case "run-all":
      return Response.json(startRunAll());
    case "stop":
      stopRunAll();
      return Response.json({ ok: true });
    case "enqueue": {
      const text = fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
      const added = enqueue(root, parsePipeline(text));
      return Response.json({ added });
    }
    case "draft-next": {
      const next = readQueue(root).find((j: { status: string; ats: string }) => j.status === "pending");
      if (!next) return Response.json({ result: null });
      return Response.json({ queued: enqueueTask(next.id, "fill").position, id: next.id });
    }
    case "draft":
      // Queued, never refused: one browser job runs at a time, the rest wait.
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      return Response.json({ ok: true, queued: enqueueTask(id, "fill").position });
    case "dequeue":
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      return Response.json({ ok: dequeueTask(id) });
    case "settings": {
      const b = body as Body & { autoSubmit?: unknown; orchestrator?: unknown; maxYears?: unknown; humanCheck?: unknown };
      const ms = Number((body as Body & { minScore?: unknown }).minScore);
      return Response.json(writeSettings({ ...(typeof b.autoSubmit === "boolean" ? { autoSubmit: b.autoSubmit } : {}), ...(Number.isFinite(ms) && ms >= 0 && ms <= 5 ? { minScore: ms } : {}), ...(b.humanCheck === "skip" || b.humanCheck === "wait" ? { humanCheck: b.humanCheck } : {}), ...(b.orchestrator === "claude" || b.orchestrator === "classic" ? { orchestrator: b.orchestrator } : {}), ...(Number.isInteger(Number(b.maxYears)) && Number(b.maxYears) >= 0 && Number(b.maxYears) <= 40 ? { maxYears: Number(b.maxYears) } : {}) }));
    }
    case "save":
    case "confirm": {
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      const draft = readDraft(root, id);
      if (!draft) return Response.json({ error: "no draft" }, { status: 404 });
      const answers = body.answers && typeof body.answers === "object" ? body.answers : {};
      const fields = draft.fields as DraftField[];
      for (const f of fields) {
        if (typeof answers[f.id] === "string") {
          f.answer = answers[f.id];
          if (f.answer.trim()) {
            f.open = false;
            f.source = f.source === "none" ? "bank" : f.source;
          }
        }
      }
      if (typeof body.resume === "string" && draft.resume && body.resume !== draft.resume.name) {
        const dir = path.resolve(root, "..", "resumes");
        const file = ["pdf", "docx"].map((e) => path.join(dir, `${body.resume}.${e}`)).find((p) => fs.existsSync(p));
        if (!file) return Response.json({ error: `no upload file for resume ${body.resume}` }, { status: 400 });
        draft.resume = { ...draft.resume, name: body.resume, upload: file, reason: "chosen on review page" };
      }
      if (typeof body.coverLetter === "string") draft.coverLetter = body.coverLetter.slice(0, 6000);
      writeDraft(root, id, draft);
      if (body.saveToBank !== false) {
        saveAnswers(root, fields.filter((f) => f.type !== "file" && typeof answers[f.id] === "string" && answers[f.id].trim()).map((f) => ({ question: f.label, value: answers[f.id] })));
      }
      const open = fields.filter((f) => f.open && !f.answer && f.required).length;
      updateJob(root, id, { openQuestions: open });
      if (body.action === "save") return Response.json({ ok: true, open });
      // Unanswered questions no longer block: the submit pass has the AI answer
      // every required field from the questionnaire and resume.
      const cur = readQueue(root).find((x: { id: string }) => x.id === id);
      if (!cur || !["needs_review", "failed", "confirmed"].includes(cur.status) || /clicked submit/.test(cur.error || "")) {
        return Response.json({ error: "this application was already submitted or a submit was attempted; finish it by hand" }, { status: 409 });
      }
      return Response.json({ ok: true, status: "queued", queued: enqueueTask(id, "submit").position });
    }
    case "code": {
      // Not behind the browser lock: the held-open form has its own session,
      // and the emailed code expires while a long fill run would hold the lock.
      if (!id || typeof body.code !== "string") return Response.json({ error: "id and code required" }, { status: 400 });
      return Response.json(await enterCode(id, body.code));
    }
    case "skip":
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      updateJob(root, id, { status: "skipped" });
      return Response.json({ ok: true });
    case "retry": {
      if (!id) return Response.json({ error: "id required" }, { status: 400 });
      const j = readQueue(root).find((x: { id: string }) => x.id === id);
      if (!j || !["failed", "needs_you", "skipped"].includes(j.status)) return Response.json({ error: "only failed, needs_you or skipped jobs can be retried" }, { status: 400 });
      if (j.submittedAt || /clicked submit/.test(j.error || "")) return Response.json({ error: "submit was already clicked for this job; finish it by hand to avoid a duplicate application" }, { status: 400 });
      updateJob(root, id, { status: "pending", error: null });
      return Response.json({ ok: true });
    }
    default:
      return Response.json({ error: `unknown action ${body.action}` }, { status: 400 });
  }
}
