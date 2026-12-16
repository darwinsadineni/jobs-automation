"use client";

// Auto-apply review page (local fork addition). Lists the queue, drafts jobs one
// at a time, and shows one card per drafted application: resume picked, every
// filled field (editable), the open questions to answer, and Confirm & Submit.
import { useCallback, useEffect, useRef, useState } from "react";

type Job = { id: string; url: string; company: string; title: string; location?: string; ats: string; status: string; updated?: string; error?: string | null; openQuestions?: number; resume?: string; tracker?: number; score?: number; verdict?: string };
type Field = { id: string; type: string; label: string; required: boolean; options?: string[]; answer: string; source: string; open: boolean; sensitive: boolean };
type Draft = { id: string; url: string; title: string; company: string; ats: string; resume: { name: string; reason: string; ranking: { name: string; score: number }[] } | null; fields: Field[]; issues: { level: string; message: string }[]; shot: string | null; coverLetter?: string; review?: { corrected: { id: string; label: string; from: string; to: string; why: string }[] } };
type Q = { key: string; group: string; label: string; type: string; options?: string[] };
type RunnerInfo = { running: boolean; stopRequested: boolean; done: number; total: number; current: { id: string; kind: "evaluate" | "fill" | "submit" } | null; queued: { id: string; kind: "evaluate" | "fill" | "submit"; position: number }[]; autoSubmit: boolean; minScore: number; orchestrator?: "claude" | "classic"; maxYears?: number; humanCheck?: "skip" | "wait" };
/** "Running now" / "Queued #3 to submit" / "" for a job, from the server queue. */
function queueLabel(runner: RunnerInfo | undefined, id: string): string {
  if (!runner) return "";
  if (runner.current?.id === id) return runner.current.kind === "submit" ? "Submitting now" : runner.current.kind === "evaluate" ? "Evaluating now" : "Filling now";
  const q = runner.queued?.find((t) => t.id === id);
  return q ? `Queued #${q.position} (${q.kind})` : "";
}

type MatchInfo = { resume: string; score: number; ranked: { name: string; score: number }[]; skills: string[]; present: string[]; missing: string[]; hasJd: boolean; salary: string } | null;
type Posting = { id: string; url: string; company: string; title: string; location: string; postedAt: string; match: MatchInfo };
type LiveOffer = { company: string; title: string; url: string; location: string | null; postedAt: string | null; source: string };
type State = { human?: { since: string; message: string } | null; matches: Posting[]; matcher: { running: boolean; done: number; total: number; current: string | null }; scans: { running: boolean; live?: LiveOffer[]; current: string | null; done: number; total: number; found: number; errors: string[]; finishedAt: string | null; jobs: { id: string; name: string; every: number; unit: string; sinceDays?: number; lastRunAt: string | null }[] }; email: { connected: boolean; email: string; host: string }; queue: Job[]; drafts: Record<string, Draft>; resumes: string[]; busy: string | null; runner?: RunnerInfo; questionnaire: Record<string, string>; schema: Q[]; missing: string[] };

function QuestionnairePanel({ state, onSaved }: { state: State; onSaved: (msg: string) => void }) {
  const [vals, setVals] = useState<Record<string, string>>(state.questionnaire || {});
  const [saving, setSaving] = useState(false);
  const groups = [...new Set(state.schema.map((q) => q.group))];
  const missing = state.schema.filter((q) => !(vals[q.key] || "").trim()).length;
  const save = async () => {
    setSaving(true);
    try {
      const r = await api({ action: "questionnaire", questionnaire: vals });
      onSaved(`Saved. Filled ${r.filled} open question(s) on jobs waiting for review.`);
    } catch (e) {
      onSaved((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const cls = "mt-1 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm";
  return (
    <div className="mt-5 rounded-2xl border border-border bg-surface/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-base font-medium text-foreground">My answers</div>
          <div className="text-xs text-muted">Answer once. Every application is filled from these; applications only ask you about things these don&apos;t cover.</div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-xs ${missing ? "text-amber-500" : "text-emerald-500"}`}>{missing ? `${missing} unanswered` : "Complete"}</span>
          <button onClick={save} disabled={saving} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-50">{saving ? "Saving…" : "Save answers"}</button>
        </div>
      </div>
      {groups.map((g) => (
        <div key={g} className="mt-4">
          <div className="text-xs font-medium uppercase tracking-wide text-faint">{g}</div>
          <div className="mt-1 grid gap-3 sm:grid-cols-2">
            {state.schema.filter((q) => q.group === g).map((q) => {
              const v = vals[q.key] ?? "";
              const set = (x: string) => setVals((p) => ({ ...p, [q.key]: x }));
              return (
                <label key={q.key} className={`block ${q.type === "textarea" ? "sm:col-span-2" : ""}`}>
                  <span className={`text-xs ${v ? "text-muted" : "text-amber-500"}`}>{q.label}</span>
                  {q.options ? (
                    <select className={cls} value={v} onChange={(e) => set(e.target.value)}>
                      <option value="">Choose…</option>
                      {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : q.type === "textarea" ? (
                    <textarea className={cls} rows={3} value={v} onChange={(e) => set(e.target.value)} />
                  ) : (
                    <input className={cls} value={v} onChange={(e) => set(e.target.value)} />
                  )}
                </label>
              );
            })}
          </div>
        </div>
      ))}
      <div className="mt-4 flex justify-end">
        <button onClick={save} disabled={saving} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-50">{saving ? "Saving…" : "Save answers"}</button>
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting to fill",
  drafting: "Filling…",
  needs_review: "Ready for review",
  confirmed: "Confirmed",
  submitting: "Submitting…",
  needs_code: "Needs email code",
  submitted: "Submitted",
  failed: "Failed",
  needs_you: "Needs you",
  skipped: "Skipped",
};

async function api(body: unknown) {
  const r = await fetch("/api/autoapply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

type Autopilot = {
  enabled: boolean;
  continuous: boolean;
  sweep?: { next: number; n: number; passStartedAt: string | null; lastPassAt: string | null; passFound: number; lastPassFound: number | null };
  sinceDays: 1 | 3 | 7 | 14;
  everyHours: number;
  minMatch: number;
  autoApply: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  running: boolean;
  run: null | { stage: string; scanned: number; rated: number; queued: number; belowMin: number; manual: number; error: string | null; finishedAt: string | null };
  lastRun: null | { stage: string; scanned: number; rated: number; queued: number; belowMin: number; manual: number; error: string | null; finishedAt: string | null };
};
type Row = Job & { postedAt?: string; submittedAt?: string; updated?: string; match: null | { resume: string; score: number; present: string[]; missing: string[]; salary: string; postedAt: string; hasJd: boolean } };
type FullState = State & { autopilot: Autopilot; pipeline: Row[] };

/** Sort order for every list: the most recently touched job first. */
const lastTouched = (j: { submittedAt?: string; updated?: string; added?: string | null; postedAt?: string }) => String(j.submittedAt || j.updated || j.added || j.postedAt || "");
const newestFirst = (a: Parameters<typeof lastTouched>[0], b: Parameters<typeof lastTouched>[0]) => lastTouched(b).localeCompare(lastTouched(a));

const WINDOWS = [
  { days: 1, label: "24 hours" },
  { days: 3, label: "3 days" },
  { days: 7, label: "7 days" },
  { days: 14, label: "2 weeks" },
] as const;

/** Pipeline stage of a job, for the list's badge and filter. */
function stageOf(r: Row, queued: string): { key: "new" | "applying" | "applied" | "needs" | "skipped"; label: string } {
  if (r.status === "submitted") return { key: "applied", label: r.tracker ? `Applied · tracker #${r.tracker}` : "Applied" };
  if (queued) return { key: "applying", label: queued };
  if (["drafting", "confirmed", "submitting"].includes(r.status)) return { key: "applying", label: "Applying…" };
  if (r.status === "new") return { key: "new", label: r.match ? "Rated" : "Rating…" };
  if (r.status === "pending") return { key: "new", label: r.score ? `Evaluated ${r.score}/5${r.verdict ? ` · ${r.verdict}` : ""}` : "Waiting for evaluation" };
  if (r.status === "skipped") return { key: "skipped", label: "Skipped" };
  return { key: "needs", label: { needs_code: "Needs email code", needs_review: "Check answers", failed: "Not sent", needs_you: "Apply by hand" }[r.status] ?? r.status };
}

/** Shared data for the Scanner, Evaluation and Auto apply pages. */
function useAutoapply() {
  const [state, setState] = useState<FullState | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/autoapply", { cache: "no-store" });
    setState(await r.json());
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (!document.hidden) load(); // nobody is looking: don't ask the server
    }, 5000);
    return () => clearInterval(t);
  }, [load]);
  return { state, load };
}

function PageHead({ title, sub }: { title: string; sub: string }) {
  return (
    <>
      <h1 className="font-display text-2xl tracking-tight text-landing">{title}</h1>
      <p className="mt-1 text-sm text-muted">{sub}</p>
    </>
  );
}

/** Jobs the running scan has found so far (they join the list below, rated, when it finishes). */
function LiveScanList({ live, current }: { live: LiveOffer[]; current: string | null }) {
  return (
    <div className="mt-6 rounded-2xl border border-brand/40 bg-brand/5 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-base font-medium">
          <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-brand align-middle" aria-hidden />
          Found in this scan so far ({live.length})
        </div>
        <div className="text-xs text-muted">{current ? `Scanning ${current}` : "Scanning…"}</div>
      </div>
      <p className="mt-0.5 text-xs text-muted">Live, as the scan finds them. When this scan finishes they are rated against your resumes and move into the list below, ready to send to evaluation.</p>
      {live.length === 0 ? (
        <p className="mt-3 text-xs text-faint">No matching jobs yet in this scan…</p>
      ) : (
        <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto pr-1">
          {live.slice().reverse().map((o) => (
            <li key={o.url} className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-lg border border-border bg-surface/40 px-3 py-1.5 text-sm">
              <a href={o.url} target="_blank" rel="noreferrer" className="min-w-0 hover:underline">
                <b>{o.company}</b> · {o.title}
              </a>
              <span className="text-xs text-faint">
                {[o.location, o.postedAt ? `posted ${o.postedAt}` : null, o.source].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── 1 · Job Scanner ──────────────────────────────────────────────────────────
export function ScannerView() {
  const { state, load } = useAutoapply();
  const [msg, setMsg] = useState("");
  if (!state) return <div className="px-6 py-10 text-sm text-muted">Loading…</div>;
  const ap = state.autopilot;
  const run = ap.running ? ap.run : ap.lastRun;
  const stage = run?.stage ?? "";
  const set = async (patch: Record<string, unknown>) => {
    await api({ action: "autopilot-settings", ...patch }).catch((e) => setMsg(e.message));
    load();
  };
  const rated = state.pipeline.filter((r) => r.status === "new").length;
  const stepCls = (active: boolean, done: boolean) => `flex-1 rounded-lg border px-3 py-2 ${active ? "border-brand bg-brand/10" : done ? "border-emerald-500/40" : "border-border"}`;
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <PageHead title="Job Scanner" sub="Scans the job boards for new postings, then rates each one against your resumes." />
      <div className="mt-5 rounded-2xl border border-border bg-surface/30 p-5">
        <div className="text-sm font-medium">Jobs posted in the last</div>
        <div className="mt-2 inline-flex rounded-lg border border-border bg-surface/40 p-0.5">
          {WINDOWS.map((w) => (
            <button key={w.days} onClick={() => set({ sinceDays: w.days })} className={`rounded-md px-4 py-1.5 text-sm ${ap.sinceDays === w.days ? "bg-brand-soft font-medium text-brand-text" : "text-muted hover:text-foreground"}`}>
              {w.label}
            </button>
          ))}
        </div>

        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={ap.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Scan automatically:
          <select value={ap.continuous ? "c" : String(ap.everyHours)} onChange={(e) => set(e.target.value === "c" ? { continuous: true } : { continuous: false, everyHours: Number(e.target.value) })} className="rounded border border-border bg-surface px-1 py-0.5">
            <option value="c">continuously: every company, slice by slice</option>
            {[3, 6, 12, 24].map((h) => <option key={h} value={h}>a random sample every {h} hours</option>)}
          </select>
        </label>
        {ap.continuous && ap.sweep && (
          <div className="mt-2 max-w-xl">
            <div className="flex justify-between text-xs text-muted">
              <span>Current pass: slice {Math.min(ap.sweep.next + (ap.running ? 1 : 0), ap.sweep.n)} of {ap.sweep.n} · {ap.sweep.passFound} new job(s) so far</span>
              <span>{ap.sweep.lastPassAt ? `last full pass ${new Date(ap.sweep.lastPassAt).toLocaleString()} (${ap.sweep.lastPassFound ?? 0} jobs)` : "first pass in progress"}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-border/60">
              <div className="h-full rounded-full bg-brand" style={{ width: `${(100 * ap.sweep.next) / ap.sweep.n}%` }} />
            </div>
            <p className="mt-1 text-xs text-faint">Every company on Greenhouse, Lever, Ashby, Workday, BambooHR and Paylocity (~49,000) plus the Workable feed, read about 2,000 at a time. A full pass takes roughly 6 hours, then starts again.</p>
          </div>
        )}
        <p className="mt-1 text-xs text-faint">
          {ap.lastRunAt ? `Last scan ${new Date(ap.lastRunAt).toLocaleString()}` : "Not run yet"}
          {ap.enabled && ap.nextRunAt && !ap.running ? ` · next ${new Date(ap.nextRunAt).toLocaleString()}` : ""}
        </p>

        <div className="mt-4 flex items-center gap-3">
          <button
            onClick={async () => {
              const r = await api({ action: "autopilot-run" });
              setMsg(r.started ? "Scanning…" : `Not started: ${r.reason}`);
              load();
            }}
            disabled={ap.running}
            className="rounded-md bg-brand px-5 py-2 text-sm font-medium text-brand-foreground disabled:opacity-50"
          >
            {ap.running ? "Scanning…" : "Scan now"}
          </button>
          {ap.running && (
            <button
              onClick={async () => {
                if (!confirm("Stop the scan now? Jobs it has already found are kept, and automatic scanning is turned off until you turn it back on.")) return;
                const r = await api({ action: "scan-stop" }).catch((e) => ({ error: e.message }));
                setMsg("error" in r ? r.error : r.stopped ? "Stopping… jobs found so far are being added to the list." : "No scan is running.");
                load();
              }}
              className="rounded-md border border-red-500/50 px-4 py-2 text-sm font-medium text-red-800 hover:bg-red-500/10 dark:text-red-400"
            >
              Stop scan
            </button>
          )}
          {msg && <span className="text-xs text-muted">{msg}</span>}
        </div>

        <div className="mt-4 flex flex-col gap-2 text-xs sm:flex-row">
          <div className={stepCls(stage === "scanning", !!run && stage !== "scanning")}>
            <div className="font-medium text-foreground">Scan</div>
            <div className="text-muted">{stage === "scanning" ? `Scanning ${state.scans.current ?? ""}…` : run ? `${run.scanned} new job(s) found` : "Your scheduled scans' job boards"}</div>
          </div>
          <div className={stepCls(stage === "rating", stage === "applying" || stage === "done")}>
            <div className="font-medium text-foreground">Rate</div>
            <div className="text-muted">{run ? `${run.rated} rated against your resumes` : "Best resume per job"}</div>
          </div>
          <a href="#scanned" className={stepCls(false, stage === "done")}>
            <div className="font-medium text-foreground">Your pick ↓</div>
            <div className="text-muted">{rated} job(s) in the list below</div>
          </a>
        </div>
        {run?.error && <p className="mt-2 text-xs text-red-800 dark:text-red-400">Stopped: {run.error}</p>}
        {state.scans.errors.length > 0 && <p className="mt-1 text-xs text-red-800 dark:text-red-400">Scan warnings: {state.scans.errors.join("; ")}</p>}
      </div>

      {state.scans.running && <LiveScanList live={state.scans.live ?? []} current={state.scans.current} />}
      <ScannedList state={state} reload={load} />

      <div className="mt-6 rounded-2xl border border-border p-5 text-sm">
        <div className="font-medium">What gets scanned</div>
        <p className="mt-1 text-xs text-muted">The job titles, locations and job boards come from your scheduled scans. Edit them on the <a href="/scheduled-scans" className="text-brand-text hover:underline">Scheduled scans</a> page (under More).</p>
        <ul className="mt-2 space-y-1 text-xs">
          {state.scans.jobs.map((j) => (
            <li key={j.id}>• {j.name}{j.lastRunAt ? ` · last ran ${new Date(j.lastRunAt).toLocaleString()}` : ""}</li>
          ))}
          {state.scans.jobs.length === 0 && <li className="text-red-800 dark:text-red-400">No scheduled scans yet: create one first.</li>}
        </ul>
      </div>
    </div>
  );
}

/** Paste a job link → read the posting → Jobs for evaluation. */
function PasteLink({ reload }: { reload: () => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const link = url.trim();
    if (!link) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api({ action: "add-link", url: link });
      setMsg({ ok: true, text: `${r.company} · ${r.title} ${r.again ? "is being evaluated again" : "sent to evaluation"}.${r.hasJd === false ? " Couldn't read the full description; the AI will judge from what it can." : ""}` });
      setUrl("");
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <form onSubmit={submit} className="mt-4 rounded-xl border border-border bg-surface/30 px-4 py-3">
      <div className="text-sm font-medium">Paste a job link</div>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://boards.greenhouse.io/company/jobs/123…"
          className="min-w-[240px] flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-sm"
          aria-label="Job link"
        />
        <button type="submit" disabled={busy || !url.trim()} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-40">
          {busy ? "Reading the posting…" : "Send to evaluation"}
        </button>
      </div>
      {msg ? (
        <p className={`mt-1.5 text-xs ${msg.ok ? "text-emerald-800 dark:text-emerald-400" : "text-red-800 dark:text-red-400"}`}>
          {msg.text}
          {msg.ok && <> <a href="/evaluation" className="underline">Open Jobs for evaluation →</a></>}
        </p>
      ) : (
        <p className="mt-1.5 text-xs text-faint">Use the employer&apos;s own page (Greenhouse, Lever, Ashby, Workday, company careers site), not LinkedIn or Indeed.</p>
      )}
    </form>
  );
}

/** Scanned jobs not yet sent to evaluation or rejected. */
function ScannedList({ state, reload }: { state: FullState; reload: () => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // Newest posting first; same day: the one found last first.
  const rows = state.pipeline
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.status === "new")
    .sort((a, b) => String(b.r.match?.postedAt || b.r.postedAt || "").localeCompare(String(a.r.match?.postedAt || a.r.postedAt || "")) || b.i - a.i)
    .map(({ r }) => r);
  const ids = new Set(rows.map((r) => r.id));
  const picked = [...sel].filter((id) => ids.has(id)); // rows that left the list drop out of the selection
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const send = async () => {
    setBusy(true);
    try {
      const r = await api({ action: "evaluate-matches", ids: picked });
      setMsg(`${r.added} sent to Jobs for evaluation.`);
      setSel(new Set());
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      reload();
    }
  };
  const reject = async () => {
    setBusy(true);
    try {
      await api({ action: "dismiss-matches", ids: picked });
      setMsg(`${picked.length} rejected. They won't show up again.`);
      setSel(new Set());
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <div id="scanned" className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-base font-medium">Scanned jobs ({rows.length})</div>
        {state.matcher.running && <span className="text-xs text-muted">Rating… {state.matcher.done}/{state.matcher.total}</span>}
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>
      <p className="mt-0.5 text-xs text-muted">New jobs from every scan land here. Send the ones you want to evaluation; reject the rest. Jobs you sent or rejected never come back here.</p>
      <PasteLink reload={reload} />

      <div className="sticky top-2 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 shadow-sm">
        <label className="flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" disabled={!rows.length} checked={rows.length > 0 && picked.length === rows.length} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
          {picked.length ? `${picked.length} selected` : "Select all"}
        </label>
        <button onClick={send} disabled={busy || !picked.length} className="rounded-md bg-brand px-3 py-1 text-sm text-brand-foreground disabled:opacity-40">Send to evaluation</button>
        <button onClick={reject} disabled={busy || !picked.length} className="rounded-md border border-border px-3 py-1 text-sm disabled:opacity-40">Reject</button>
        {picked.length > 0 && <button onClick={() => setSel(new Set())} className="text-xs text-muted">Clear</button>}
      </div>

      <div className="mt-3 space-y-2">
        {rows.length === 0 && <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-faint">No new jobs. Click Scan now, or wait for the next automatic scan.</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-start gap-3">
            <input type="checkbox" className="mt-4" checked={sel.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.company} ${r.title}`} />
            <div className="min-w-0 flex-1">
              <PipelineRow r={r} st={stageOf(r, "")} reload={reload} actions={false} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 2 · Jobs for evaluation ──────────────────────────────────────────────────
export function EvaluationView() {
  const { state, load } = useAutoapply();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState("");
  const [show, setShow] = useState<"rated" | "skipped">("rated");
  const [minMatch, setMinMatch] = useState(0);
  if (!state) return <div className="px-6 py-10 text-sm text-muted">Loading…</div>;
  // Jobs sent here from the Job Scanner: being evaluated, or evaluated and waiting.
  const inEval = (r: Row) => {
    const q = queueLabel(state.runner, r.id);
    return r.status === "pending" && (!q || /evaluat/i.test(q));
  };
  const rows = state.pipeline
    .filter((r) => (show === "rated" ? inEval(r) : r.status === "skipped"))
    .filter((r) => (r.match?.score ?? 0) >= minMatch)
    .sort(newestFirst);
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const applyIds = async (ids: string[]) => {
    const r = await api({ action: "apply-many", ids });
    setMsg(`${r.queued} sent to Auto apply${r.manual ? ` · ${r.manual} Workday job(s) to apply by hand` : ""}.`);
    setSel(new Set());
    load();
  };
  const evaluateIds = async (ids: string[]) => {
    for (const id of ids) await api({ action: "evaluate", id }).catch(() => {});
    setMsg(`${ids.length} queued for evaluation.`);
    setSel(new Set());
    load();
  };
  const autoApply = state.autopilot.autoApply;
  const minScore = state.runner?.minScore ?? 3;
  const skipIds = async (ids: string[]) => {
    await api({ action: "dismiss-matches", ids });
    for (const id of ids) await api({ action: "skip", id }).catch(() => {});
    setSel(new Set());
    load();
  };
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <PageHead title="Jobs for evaluation" sub="Jobs you sent from the Job Scanner. The AI scores each one 1-5 against your best-fit resumes and picks the resume to send." />
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface/30 px-4 py-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={autoApply} onChange={async (e) => { await api({ action: "autopilot-settings", autoApply: e.target.checked }).catch(() => {}); load(); }} />
          Apply automatically after evaluation when the score is at least
        </label>
        <select value={minScore} onChange={async (e) => { await api({ action: "settings", minScore: Number(e.target.value) }).catch(() => {}); load(); }} className="rounded border border-border bg-surface px-1 py-0.5">
          {[1, 2, 2.5, 3, 3.5, 4, 4.5].map((v) => <option key={v} value={v}>{v}/5</option>)}
        </select>
        <span className="text-xs text-faint">{autoApply ? "Jobs below it are skipped." : "Off: evaluated jobs wait here for you to click Auto apply."}</span>
      </div>
      <PasteLink reload={load} />
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {(["rated", "skipped"] as const).map((k) => (
          <button key={k} onClick={() => setShow(k)} className={`rounded-full border px-3 py-1 text-xs ${show === k ? "border-brand bg-brand/10 text-brand-text" : "border-border text-muted"}`}>
            {k === "rated" ? "To evaluate" : "Skipped"}
          </button>
        ))}
        <label className="ml-2 flex items-center gap-1.5 text-xs text-muted">
          Resume match ≥
          <select value={minMatch} onChange={(e) => setMinMatch(Number(e.target.value))} className="rounded border border-border bg-surface px-1 py-0.5">
            {[0, 30, 40, 50, 60, 70].map((v) => <option key={v} value={v}>{v ? `${v}%` : "any"}</option>)}
          </select>
        </label>
        {state.matcher.running && <span className="text-xs text-muted">Rating… {state.matcher.done}/{state.matcher.total}</span>}
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>

      {sel.size > 0 && (
        <div className="sticky top-2 z-10 mt-3 flex items-center gap-2 rounded-xl border border-brand/40 bg-surface px-3 py-2 shadow-sm">
          <span className="text-sm">{sel.size} selected</span>
          <button onClick={() => applyIds([...sel])} className="rounded-md bg-brand px-3 py-1 text-sm text-brand-foreground">Auto apply</button>
          <button onClick={() => evaluateIds([...sel])} className="rounded-md border border-border px-3 py-1 text-sm">Evaluate again</button>
          <button onClick={() => skipIds([...sel])} className="rounded-md border border-border px-3 py-1 text-sm">Skip</button>
          <button onClick={() => setSel(new Set())} className="text-xs text-muted">Clear</button>
        </div>
      )}

      <div className="mt-3 space-y-2">
        {rows.length > 0 && (
          <label className="flex items-center gap-2 px-1 text-xs text-muted">
            <input type="checkbox" checked={rows.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /> Select all ({rows.length})
          </label>
        )}
        {rows.length === 0 && <p className="text-sm text-faint">{show === "rated" ? <>Nothing here. Pick jobs in the <a href="/scanner" className="text-brand-text hover:underline">Job Scanner</a> and click Send to evaluation.</> : "Nothing skipped."}</p>}
        {rows.map((r) => (
          <div key={r.id} className="flex items-start gap-3">
            <input type="checkbox" className="mt-4" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
            <div className="min-w-0 flex-1">
              <PipelineRow r={r} st={stageOf(r, queueLabel(state.runner, r.id))} reload={load} applyLabel="Auto apply" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── 3 · Auto apply ───────────────────────────────────────────────────────────
export function AutoapplyView() {
  const { state, load } = useAutoapply();
  const [msg, setMsg] = useState("");
  const [showLive, setShowLive] = useState<boolean | null>(null);
  const [showQ, setShowQ] = useState<boolean | null>(null);
  const [tab, setTab] = useState<"applying" | "needs">("applying");
  if (!state) return <div className="px-6 py-10 text-sm text-muted">Loading…</div>;
  const rows = state.pipeline.map((r) => ({ r, st: stageOf(r, queueLabel(state.runner, r.id)) }));
  // Every list: most recent first.
  const applying = rows.filter((x) => x.st.key === "applying" || (x.r.status === "pending" && queueLabel(state.runner, x.r.id))).sort((a, b) => newestFirst(a.r, b.r));
  const recent = rows.filter((x) => x.st.key === "applied").sort((a, b) => newestFirst(a.r, b.r)).slice(0, 10);
  const needs = state.queue.filter((j) => ["needs_code", "needs_review", "failed", "needs_you"].includes(j.status)).sort(newestFirst);
  const questOpen = showQ ?? state.missing.length > 0;
  const liveOpen = !!state.human || (showLive ?? (!!state.runner?.running || !!state.busy));
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <PageHead title="Auto apply" sub="Fills each job with its best resume and your answers, submits it, and adds it to the Tracker." />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm" title="Submit as soon as the form is filled, unless something needs you (captcha, login, multi-step form)">
          <input type="checkbox" checked={state.runner?.autoSubmit ?? true} onChange={async (e) => { await api({ action: "settings", autoSubmit: e.target.checked }).catch(() => {}); load(); }} />
          Submit automatically
        </label>
        <label className="flex items-center gap-1.5 text-sm" title="The app never ticks 'verify you are human' boxes itself, and sends no notification. Skip: the job goes to Needs you at once and the queue moves on. Wait: it holds the job up to 8 minutes for you to tick the box in the Live view.">
          Human check
          <select value={state.runner?.humanCheck ?? "skip"} onChange={async (e) => { await api({ action: "settings", humanCheck: e.target.value }).catch(() => {}); load(); }} className="rounded-md border border-border bg-surface px-1.5 py-1 text-sm" aria-label="What to do when a verify-you-are-human check appears">
            <option value="skip">Skip the job</option>
            <option value="wait">Wait for me (no ping)</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-sm" title="Jobs whose posting asks for more years of experience than this are skipped, not applied to. 0 turns the limit off.">
          Skip jobs needing over
          <input type="number" min={0} max={40} defaultValue={state.runner?.maxYears ?? 7} key={state.runner?.maxYears ?? 7} onBlur={async (e) => { await api({ action: "settings", maxYears: Number(e.target.value) }).catch(() => {}); load(); }} className="w-14 rounded-md border border-border bg-surface px-1.5 py-1 text-sm" aria-label="Maximum years of experience" />
          years
        </label>
        <label className="flex items-center gap-1.5 text-sm" title="Claude drives each application step by step (reads every page, answers, creates accounts, reads email codes). Classic uses the older scripted steps.">
          Run by
          <select value={state.runner?.orchestrator ?? "claude"} onChange={async (e) => { await api({ action: "settings", orchestrator: e.target.value }).catch(() => {}); load(); }} className="rounded-md border border-border bg-surface px-1.5 py-1 text-sm" aria-label="Who runs each application">
            <option value="claude">Claude (drives every step)</option>
            <option value="classic">Classic (scripted steps)</option>
          </select>
        </label>
        {state.runner?.running && (
          <button onClick={async () => { await api({ action: "stop" }); setMsg("Stopping after the current job…"); load(); }} className="rounded-md border border-red-500/50 px-3 py-1.5 text-sm text-red-800 dark:text-red-400">
            Stop
          </button>
        )}
        <button onClick={() => setShowLive(!liveOpen)} className={`rounded-md border px-3 py-1.5 text-sm ${liveOpen ? "border-brand text-brand-text" : "border-border"}`}>
          {state.busy ? <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-red-500 align-middle" /> : null}
          Live view
        </button>
        <button onClick={() => setShowQ(!questOpen)} className="rounded-md border border-border px-3 py-1.5 text-sm">
          My answers{state.missing.length > 0 && <span className="ml-1 text-amber-800 dark:text-amber-400">({state.missing.length} left)</span>}
        </button>
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>
      {state.human && (
        <div role="alert" className="mt-4 rounded-xl border border-amber-500/60 bg-amber-500/15 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <b>An application is waiting for you.</b> {state.human.message.replace(/ Open Auto apply → Live view and/, " In the Live view below,")}
        </div>
      )}
      {questOpen && <QuestionnairePanel state={state} onSaved={(m) => { setMsg(m); load(); }} />}
      {liveOpen && <LivePanel />}

      <div className="mt-5 flex flex-wrap gap-1 border-b border-border">
        {([
          ["applying", `Applying (${applying.length})`],
          ["needs", `Needs you (${needs.length})`],
        ] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-brand font-medium text-foreground" : "border-transparent text-muted hover:text-foreground"}`}>
            {label}
          </button>
        ))}
        <a href="/email" className="-mb-px ml-auto border-b-2 border-transparent px-3 py-2 text-sm text-muted hover:text-foreground">Email login →</a>
      </div>

      {tab === "applying" && (
        <div className="mt-4 space-y-2">
          {applying.length === 0 && <p className="text-sm text-faint">Nothing being applied to right now. Choose jobs in <a href="/evaluation" className="text-brand-text hover:underline">Jobs for evaluation</a>, or turn on auto-apply in the <a href="/scanner" className="text-brand-text hover:underline">Job Scanner</a>.</p>}
          {applying.map(({ r, st }) => <PipelineRow key={r.id} r={r} st={st} reload={load} />)}
          {recent.length > 0 && (
            <>
              <div className="pt-4 text-xs font-medium uppercase tracking-wide text-faint">Recently applied (see all in the <a href="/pipeline" className="text-brand-text hover:underline">Tracker</a>)</div>
              {recent.map(({ r, st }) => <PipelineRow key={r.id} r={r} st={st} reload={load} />)}
            </>
          )}
        </div>
      )}

      {tab === "needs" && (
        <div className="mt-4 space-y-4">
          {needs.length === 0 && <p className="text-sm text-faint">Nothing needs you.</p>}
          {needs.map((j) =>
            state.drafts[j.id] ? (
              <DraftCard key={j.id} job={j} draft={state.drafts[j.id]} resumes={state.resumes} onChange={load} queued={queueLabel(state.runner, j.id)} />
            ) : (
              <JobRow key={j.id} job={j} onChange={load} queued={queueLabel(state.runner, j.id)} />
            ),
          )}
        </div>
      )}

    </div>
  );
}

function PipelineRow({ r, st, reload, applyLabel = "Apply now", actions = true }: { r: Row; st: ReturnType<typeof stageOf>; reload: () => void; applyLabel?: string; actions?: boolean }) {
  const m = r.match;
  const posted = m?.postedAt || r.postedAt;
  const badge = {
    applied: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
    applying: "bg-brand/15 text-brand-text",
    needs: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
    new: "bg-surface text-foreground",
    skipped: "bg-surface text-muted",
  }[st.key];
  const act = (action: string) => api({ action, id: r.id }).then(reload, (e) => alert(e.message));
  return (
    <div className="rounded-xl border border-border bg-surface/30 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <a href={r.url} target="_blank" rel="noreferrer" className="text-sm text-foreground hover:underline">
            <b>{r.company}</b> · {r.title}
          </a>
          <div className="text-xs text-faint">{[r.location, posted && `posted ${posted}`, r.ats === "workday" && "Workday"].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="flex items-center gap-2">
          {st.key === "applied" && r.tracker ? (
            <a href={`/pipeline/${r.tracker}`} className={`rounded-full px-2.5 py-0.5 text-xs ${badge}`}>{st.label} →</a>
          ) : (
            <span className={`rounded-full px-2.5 py-0.5 text-xs ${badge}`} title={r.error || ""}>{st.label}</span>
          )}
          {actions && r.status === "pending" && !r.score && st.key === "new" && (
            <button onClick={() => act("evaluate")} className="rounded-md border border-border px-2 py-0.5 text-xs">Evaluate</button>
          )}
          {actions && (st.key === "new" || (st.key === "skipped") || (st.key === "needs" && ["failed", "needs_review", "needs_you"].includes(r.status))) && (
            <button onClick={() => act("apply-now")} className="rounded-md border border-brand/50 px-2 py-0.5 text-xs text-brand-text">{applyLabel}</button>
          )}
          {actions && st.key !== "applied" && st.key !== "applying" && r.status !== "skipped" && (
            <button onClick={() => (r.status === "new" ? api({ action: "dismiss-matches", ids: [r.id] }).then(reload) : act("skip"))} className="rounded-md border border-border px-2 py-0.5 text-xs text-muted">Skip</button>
          )}
        </div>
      </div>
      {m ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <span className="mr-1 text-xs text-muted">
            Resume: <b className="text-foreground">{m.resume.replace(/^[^_]+_[^_]+_/, "").replace(/_/g, " ")}</b> <span className={m.score >= 60 ? "text-emerald-800 dark:text-emerald-400" : m.score >= 40 ? "text-amber-800 dark:text-amber-400" : "text-muted"}>{m.score}%</span>
          </span>
          {m.present.map((k) => <span key={`p${k}`} className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-800 dark:text-emerald-400" title="On your resume">{k}</span>)}
          {m.missing.map((k) => <span key={`m${k}`} className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted line-through decoration-faint/60" title="Asked for, not on your resume">{k}</span>)}
          <span className="ml-auto rounded bg-surface px-1.5 py-0.5 text-[11px] text-foreground">💲 {m.salary || "pay not listed"}</span>
        </div>
      ) : (
        <div className="mt-1 text-xs text-faint">Not rated yet.</div>
      )}
      {st.key === "needs" && r.error && <div className="mt-1 text-xs text-amber-800 dark:text-amber-400">{r.error}</div>}
    </div>
  );
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

/** The candidate applied on the employer's site themselves → mark sent, add to the Tracker. */
function AppliedManually({ job, onChange, big }: { job: Job; onChange: () => void; big?: boolean }) {
  if (["submitted", "submitting"].includes(job.status) || job.tracker) return null;
  return (
    <button
      onClick={async () => {
        if (!confirm(`Mark ${job.company || "this job"} as applied by you and add it to the Tracker?`)) return;
        try {
          const r = await api({ action: "applied-manually", id: job.id });
          alert(r.tracker ? `Added to the Tracker as #${r.tracker}.` : "Marked as applied.");
        } catch (e) {
          alert((e as Error).message);
        }
        onChange();
      }}
      className={`rounded-md border border-emerald-600/50 text-emerald-800 hover:bg-emerald-500/10 dark:text-emerald-400 ${big ? "px-3 py-1.5 text-sm" : "px-2.5 py-1 text-xs"}`}
    >
      Applied manually
    </button>
  );
}

function JobRow({ job, onChange, queued }: { job: Job; onChange: () => void; queued: string }) {
  const fillNow = async () => {
    try {
      await api({ action: "draft", id: job.id });
    } catch (e) {
      alert((e as Error).message);
    } finally {
      onChange();
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface/30 px-4 py-3">
      <div className="min-w-0">
        <div className="truncate text-sm text-foreground">
          <b>{job.company || "?"}</b> · {job.title}
        </div>
        <div className="text-xs text-faint">
          {STATUS_LABEL[job.status]}{job.updated ? ` ${when(job.updated)}` : ""} · {job.ats}{job.score ? ` · evaluated ${job.score}/5 ${job.verdict ?? ""}` : ""} {job.error ? `· ${job.error}` : ""}
        </div>
      </div>
      <div className="flex gap-2">
        {queued ? (
          <span className="flex items-center gap-1.5 rounded-md bg-brand/10 px-2.5 py-1 text-xs text-brand-text">
            {queued}
            {queued.startsWith("Queued") && (
              <button onClick={() => api({ action: "dequeue", id: job.id }).then(onChange)} className="text-muted hover:text-foreground" title="Remove from queue">✕</button>
            )}
          </span>
        ) : (
          job.status === "pending" && (
            <button onClick={fillNow} className="rounded-md bg-brand px-2.5 py-1 text-xs text-brand-foreground">
              Fill now
            </button>
          )
        )}
        {!queued && ["pending", "skipped", "needs_you", "failed"].includes(job.status) && (
          <button onClick={() => api({ action: "evaluate", id: job.id }).then(onChange, (e) => alert(e.message))} className="rounded-md border border-brand/50 px-2.5 py-1 text-xs text-brand-text">
            {job.score ? "Re-evaluate" : "Evaluate"}
          </button>
        )}
        <a href={job.url} target="_blank" rel="noreferrer" className="rounded-md border border-border px-2.5 py-1 text-xs">Open</a>
        {["failed", "needs_you", "skipped"].includes(job.status) && (
          <button onClick={() => api({ action: "retry", id: job.id }).then(onChange, (e) => alert(e.message))} className="rounded-md border border-border px-2.5 py-1 text-xs">Retry</button>
        )}
        {["failed", "needs_you", "skipped", "needs_review", "needs_code", "pending"].includes(job.status) && <AppliedManually job={job} onChange={onChange} />}
        {job.status !== "skipped" && job.status !== "submitted" && (
          <button onClick={() => api({ action: "skip", id: job.id }).then(onChange)} className="rounded-md border border-border px-2.5 py-1 text-xs text-muted">Skip</button>
        )}
      </div>
    </div>
  );
}

function DraftCard({ job, draft, resumes, onChange, queued }: { job: Job; draft: Draft; resumes: string[]; onChange: () => void; queued: string }) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(draft.fields.map((f) => [f.id, f.answer])));
  const [resume, setResume] = useState(draft.resume?.name ?? "");
  const [cover, setCover] = useState(draft.coverLetter ?? "");
  const hasCoverField = draft.fields.some((f) => f.type === "file" && /cover\s*letter|motivation letter/i.test(f.label));
  const coverRequired = draft.fields.some((f) => f.type === "file" && f.required && /cover\s*letter|motivation letter/i.test(f.label));
  const [saveToBank, setSaveToBank] = useState(true);
  const [working, setWorking] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState("");
  // A failed submit that already clicked the button is never offered again.
  const editable = job.status === "needs_review" || (job.status === "failed" && !/clicked submit/.test(job.error || ""));

  // Open questions, plus any personal/legal answer (even one filled from the
  // profile) so the candidate always sees those before confirming.
  const open = draft.fields.filter((f) => f.type !== "file" && (f.open || f.sensitive || (f.required && !answers[f.id])));
  const filled = draft.fields.filter((f) => !open.includes(f));
  const missing = [
    ...open.filter((f) => f.required && !(answers[f.id] || "").trim()),
    ...(coverRequired && !cover.trim() ? [{ id: "__cover", label: "Cover letter" } as Field] : []),
  ];

  const send = async (action: "save" | "confirm") => {
    setError("");
    setWorking(action === "confirm" ? "Queuing…" : "Saving…");
    try {
      const r = await api({ action, id: job.id, answers, saveToBank, resume, coverLetter: cover });
      if (action === "confirm" && !r.ok) setError(r.message || r.error);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking("");
      onChange();
    }
  };

  const input = (f: Field) => {
    const v = answers[f.id] ?? "";
    const set = (val: string) => setAnswers((a) => ({ ...a, [f.id]: val }));
    const cls = "mt-1 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm disabled:opacity-60";
    if (f.type === "checkbox") {
      return (
        <label className="mt-1 flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!editable} checked={["true", "yes", "1", "on", "checked"].includes(v.toLowerCase())} onChange={(e) => set(e.target.checked ? "true" : "")} /> Yes
        </label>
      );
    }
    if (f.options && f.options.length) {
      return (
        <select className={cls} disabled={!editable} value={v} onChange={(e) => set(e.target.value)}>
          <option value="">Choose…</option>
          {f.options.map((o) => (
            <option key={o} value={o}>{o}</option>
          ))}
        </select>
      );
    }
    if (f.type === "textarea" || v.length > 120) return <textarea className={cls} rows={4} disabled={!editable} value={v} onChange={(e) => set(e.target.value)} />;
    return <input className={cls} disabled={!editable} value={v} onChange={(e) => set(e.target.value)} />;
  };

  return (
    <div className="rounded-2xl border border-border bg-surface/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-base text-foreground">
            <b>{draft.company || job.company}</b> · {job.title || draft.title}
          </div>
          <div className="text-xs text-faint">
            {draft.ats} · {STATUS_LABEL[job.status]}
            {job.score ? ` · evaluated ${job.score}/5 (${job.verdict ?? ""})` : ""}
            {job.tracker ? ` · tracker #${job.tracker}` : ""} ·{" "}
            <a href={job.url} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">open posting</a>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1">
          {editable ? (
            <button
              onClick={() => send("confirm")}
              disabled={!!working || !!queued}
              title={missing.length ? "AI will answer the remaining questions from your answers and resume, then submit" : "Submit this application now"}
              className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-brand-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              {queued || (working ? working : "Submit application")}
            </button>
          ) : (
            <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs text-muted">{STATUS_LABEL[job.status]}</span>
          )}
          {editable && (
            <span className="text-xs text-emerald-500">
              {queued ? "In the queue; it runs in the background" : missing.length ? `Ready: AI answers the ${missing.length} open question${missing.length > 1 ? "s" : ""} below (or type your own)` : "Ready to submit"}
            </span>
          )}
        </div>
      </div>

      {job.error && <p className="mt-2 text-xs text-red-500">{job.updated ? `${when(job.updated)} · ` : ""}{job.error}</p>}
      {error && <p className="mt-2 text-xs text-red-500">{error}</p>}
      {job.status === "needs_code" && <CodeBox jobId={job.id} onDone={onChange} />}
      {draft.issues.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-muted">
          {draft.issues.map((i, k) => (
            <li key={k}>{i.level === "warn" ? "⚠️" : "ℹ️"} {i.message}</li>
          ))}
        </ul>
      )}

      {draft.review && draft.review.corrected.length > 0 && (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer">AI reviewed the filled form and corrected {draft.review.corrected.length} field(s)</summary>
          <ul className="mt-1 space-y-0.5">
            {draft.review.corrected.map((c) => (
              <li key={c.id}>
                <b>{c.label.slice(0, 80)}</b>: “{c.from || "empty"}” → “{c.to}” <span className="text-faint">{c.why}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="mt-3 grid gap-4 md:grid-cols-[1fr_220px]">
        <div>
          <div className="text-xs text-muted">
            Resume:{" "}
            <select className="rounded border border-border bg-surface px-1.5 py-0.5 text-xs" disabled={!editable} value={resume} onChange={(e) => setResume(e.target.value)}>
              {resumes.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>{" "}
            <span className="text-faint">{draft.resume?.reason}</span>
          </div>

          {open.length > 0 && (
            <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3">
              <div className="text-sm font-medium text-foreground">Questions for you</div>
              <div className="text-xs text-faint">Unanswered ones need you; personal / legal ones filled from your profile are shown so you can check them.</div>
              {open.map((f) => (
                <div key={f.id} className="mt-2">
                  <div className="text-xs text-muted">
                    {f.label} {f.required && <span className="text-red-500">*</span>} {f.source === "profile" ? <span className="text-faint">(from your profile.yml: check it)</span> : f.source === "bank" ? <span className="text-faint">(your saved answer)</span> : f.sensitive ? <span className="text-faint">(personal / legal: only you answer this)</span> : null}
                  </div>
                  {input(f)}
                </div>
              ))}
            </div>
          )}

          {hasCoverField && (
            <div className="mt-3">
              <div className="text-xs text-muted">
                Cover letter {coverRequired && <span className="text-red-500">*</span>} <span className="text-faint">· drafted from your resume, uploaded as a PDF; edit freely</span>
              </div>
              <textarea className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm" rows={9} disabled={!editable} value={cover} onChange={(e) => setCover(e.target.value)} />
            </div>
          )}

          <button onClick={() => setShowAll((s) => !s)} className="mt-3 text-xs text-brand-text hover:underline">
            {showAll ? "Hide" : "Show"} the {filled.length} filled fields
          </button>
          {showAll && (
            <div className="mt-2 space-y-2">
              {filled.map((f) => (
                <div key={f.id}>
                  <div className="text-xs text-muted">
                    {f.label || f.id} <span className="text-faint">· {f.source === "ai" ? "drafted by AI" : f.source === "bank" ? "your saved answer" : f.source}</span>
                  </div>
                  {f.type === "file" ? <div className="text-sm">{f.answer || "(left empty)"}</div> : input(f)}
                </div>
              ))}
            </div>
          )}
        </div>
        {draft.shot && (
          <a href={`/api/autoapply/shot/${job.id}`} target="_blank" rel="noreferrer" title="Open full screenshot">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/autoapply/shot/${job.id}`} alt="Filled form" className="max-h-80 w-full rounded-md border border-border object-cover object-top" />
          </a>
        )}
      </div>

      {editable && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button onClick={() => send("confirm")} disabled={!!working || !!queued} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-40">
            Submit application
          </button>
          <button onClick={() => send("save")} disabled={!!working} className="rounded-md border border-border px-3 py-1.5 text-sm">Save answers</button>
          <button onClick={() => api({ action: "skip", id: job.id }).then(onChange)} className="rounded-md border border-border px-3 py-1.5 text-sm text-muted">Skip</button>
          <AppliedManually job={job} onChange={onChange} big />
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={saveToBank} onChange={(e) => setSaveToBank(e.target.checked)} /> Remember my answers for future forms
          </label>
          {working && <span className="text-xs text-muted">{working}</span>}
        </div>
      )}
    </div>
  );
}

function CodeBox({ jobId, onDone }: { jobId: string; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const send = async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await api({ action: "code", id: jobId, code });
      setNote(r.ok ? "Submitted." : r.message);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <div className="mt-3 rounded-xl border border-brand/50 bg-brand/5 p-3">
      <div className="text-sm font-medium text-foreground">Check your email for a verification code</div>
      <div className="text-xs text-muted">The employer sent a one-time code to your email. Paste it here within 10 minutes to finish submitting.</div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. AB12CD34" className="w-44 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-sm tracking-widest" />
        <button onClick={send} disabled={busy || code.trim().length < 4} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-40">{busy ? "Submitting…" : "Submit with code"}</button>
        {note && <span className="text-xs text-muted">{note}</span>}
      </div>
    </div>
  );
}

type LiveData = { human?: { since: string; message: string } | null; job: { id: string; company: string; title: string; phase: string } | null; watching: boolean; log: { t: string; msg: string }[]; runner: { running: boolean; done: number; total: number }; busy: string | null };

/** The browser, inside the UI: a live picture of the page auto-apply is driving.
 *  Click, scroll and type on it to step in (a captcha, a popup); it forwards
 *  the input to the real page. */
function LiveScreen({ tick, onInput }: { tick: number; onInput: () => void }) {
  const [focused, setFocused] = useState(false);
  const send = async (body: Record<string, unknown>) => {
    try {
      await fetch("/api/autoapply/live", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch {
      /* ignore */
    }
    onInput();
  };
  const wheelAcc = useRef(0);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <div className="w-full">
      <div
        tabIndex={0}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          if (e.key.length === 1) void send({ action: "type", text: e.key });
          else void send({ action: "key", key: e.shiftKey && e.key === "Tab" ? "Shift+Tab" : e.key });
        }}
        onWheel={(e) => {
          wheelAcc.current += e.deltaY;
          if (wheelTimer.current) clearTimeout(wheelTimer.current);
          wheelTimer.current = setTimeout(() => {
            const dy = wheelAcc.current;
            wheelAcc.current = 0;
            void send({ action: "scroll", dy });
          }, 120);
        }}
        className={`relative cursor-pointer outline-none ${focused ? "ring-2 ring-brand" : ""}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/autoapply/live?frame=1&t=${tick}`}
          alt="Live view of the application being filled"
          draggable={false}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            void send({ action: "click", x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
          }}
          className="block h-auto w-full select-none"
        />
      </div>
      <div className="px-3 py-1.5 text-[11px] text-faint">
        {focused ? "Typing goes to the form. Click outside the view to stop." : "Click on the view to interact (captcha, popup). Scroll to move the page. Best while a job is waiting, so you don't race the automation."}
      </div>
    </div>
  );
}

function LivePanel() {
  const [data, setData] = useState<LiveData | null>(null);
  const [tick, setTick] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);
  const watching = !!data?.watching;
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      if (document.hidden) return; // nobody is looking: don't ask the server
      try {
        const r = await fetch("/api/autoapply/live", { cache: "no-store" });
        if (!stop) setData(await r.json());
      } catch {
        /* server restarting */
      }
    };
    poll();
    // Fast while a page is being filled; slow when idle.
    const a = setInterval(poll, watching ? 1500 : 4000);
    return () => {
      stop = true;
      clearInterval(a);
    };
  }, [watching]);
  useEffect(() => {
    // The live screenshot only needs refreshing while a page is being watched.
    if (!watching) return;
    const b = setInterval(() => setTick((t) => t + 1), 800);
    return () => clearInterval(b);
  }, [watching]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: 0 }); // newest entry is on top
  }, [data?.log.length]);
  const active = !!data?.watching;
  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-border bg-surface/30">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="text-sm text-foreground">
          {data?.job ? (
            <>
              <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-red-500 align-middle" />
              <b>{data.job.company}</b> · {data.job.title}
            </>
          ) : (
            <span className="text-muted">Idle: nothing is being filled right now.</span>
          )}
        </div>
        {data?.runner?.running && <span className="text-xs text-muted">Fill all: {data.runner.done}/{data.runner.total} done</span>}
      </div>
      {data?.human && (
        <div role="alert" className="border-b border-amber-500/50 bg-amber-500/15 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
          <b>Your turn:</b> tick the &quot;I&apos;m not a robot&quot; / &quot;Verify you are human&quot; box in the picture below (click it right here; if pictures appear, pick them the same way). Submitting continues by itself as soon as it&apos;s done.
        </div>
      )}
      <div className="grid md:grid-cols-[1fr_300px]">
        <div className="flex min-h-[240px] items-start justify-center bg-black/5">
          {active ? (
            <LiveScreen tick={tick} onInput={() => setTick((t) => t + 1)} />
          ) : (
            <div className="p-6 text-sm text-faint">{data?.job ? data.job.phase : "The browser view appears here while a job is being filled or submitted."}</div>
          )}
        </div>
        <div ref={logRef} className="max-h-[560px] overflow-y-auto border-l border-border p-3 text-xs">
          {(data?.log ?? []).slice().reverse().map((e, i) => (
            <div key={i} className="mb-1.5">
              <span className="text-faint">{new Date(e.t).toLocaleTimeString()}</span> <span className="text-foreground">{e.msg}</span>
            </div>
          ))}
          {!data?.log.length && <div className="text-faint">No activity yet.</div>}
        </div>
      </div>
    </div>
  );
}
