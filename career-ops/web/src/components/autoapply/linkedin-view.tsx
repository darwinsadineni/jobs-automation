"use client";
// LinkedIn jobs tab (local fork addition): jobs from LinkedIn's job-alert
// emails. Never signs in to LinkedIn.
import { useCallback, useEffect, useState } from "react";

type Result = { at: string; emails: number; found: number; added: number; already: number; unresolved: number; message: string };
type Unresolved = { id: string; url: string; title: string; company: string; reason: string; at: string };
type State = { lastCheckAt: string | null; unresolved: Unresolved[]; lastResult: Result | null; mailbox: { connected: boolean; email: string }; busy: boolean };

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/autoapply/linkedin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

export function LinkedInView() {
  const [s, setS] = useState<State | null>(null);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setS(await (await fetch("/api/autoapply/linkedin", { cache: "no-store" })).json());
    } catch {
      /* restarting */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  const check = async () => {
    setMsg(null);
    try {
      await post({ action: "check" });
      setMsg({ ok: true, text: "Reading your LinkedIn alert emails… new jobs appear in the Job Scanner." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
    void load();
  };
  const paste = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await post({ action: "paste", text });
      setMsg({ ok: true, text: r.message });
      setText("");
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
      void load();
    }
  };

  const running = !!s?.busy;
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="font-display text-2xl tracking-tight text-landing">LinkedIn jobs</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Jobs from your LinkedIn <b>job-alert emails</b>. Auto-apply reads the alerts from your mailbox, finds each job&apos;s employer application page, and adds it to the Job Scanner. It never signs in to LinkedIn: automated use of a signed-in LinkedIn account breaks LinkedIn&apos;s rules and gets accounts restricted.
      </p>

      <section className="mt-5 rounded-2xl border border-border bg-surface/30 p-4 text-sm">
        <div className="font-medium">1 · Set up LinkedIn job alerts (once)</div>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
          <li>On <a href="https://www.linkedin.com/jobs/" target="_blank" rel="noreferrer" className="text-brand-text hover:underline">linkedin.com/jobs</a>, search a title (e.g. &quot;Data Analyst&quot;) and location (e.g. &quot;United States&quot;), filter <b>Date posted: Past 24 hours</b>.</li>
          <li>Turn on <b>Set alert</b> (top of the results). Repeat for each title you want: Data Scientist, BI Analyst, Business Analyst…</li>
          <li>In <a href="https://www.linkedin.com/jobs/jam/" target="_blank" rel="noreferrer" className="text-brand-text hover:underline">Job alerts settings</a>, set each alert to <b>Daily</b> and <b>Email</b>, sent to the mailbox connected on the Email login tab.</li>
        </ol>
      </section>

      <section className="mt-4 rounded-2xl border border-border bg-surface/30 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-medium">2 · Import from your alert emails</div>
            <div className="mt-0.5 text-xs text-muted">
              {s?.mailbox.connected ? <>Mailbox: <b>{s.mailbox.email}</b>. Also checked automatically with every scan.</> : <>No mailbox connected. Connect one with an app password on <a href="/email" className="text-brand-text hover:underline">5 · Email login</a>, or paste an alert below.</>}
              {s?.lastCheckAt ? ` Last checked ${new Date(s.lastCheckAt).toLocaleString()}.` : ""}
            </div>
          </div>
          <button onClick={check} disabled={running || !s?.mailbox.connected} className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-brand-foreground disabled:opacity-40">
            {running ? "Importing…" : "Check alert emails now"}
          </button>
        </div>
        {s?.lastResult && (
          <p className="mt-2 text-xs text-muted">
            Last import: {s.lastResult.message} ({s.lastResult.found} job link(s){s.lastResult.emails ? ` in ${s.lastResult.emails} email(s)` : ""}). <a href="/scanner" className="text-brand-text hover:underline">Open the Job Scanner →</a>
          </p>
        )}
      </section>

      <section className="mt-4 rounded-2xl border border-border bg-surface/30 p-4 text-sm">
        <div className="font-medium">Or paste an alert email</div>
        <p className="mt-0.5 text-xs text-muted">Open a LinkedIn job-alert email, select all, copy, and paste here. LinkedIn job links (linkedin.com/jobs/view/…) work too.</p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className="mt-2 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-xs" placeholder="Paste the alert email here…" aria-label="LinkedIn alert email text" />
        <button onClick={paste} disabled={busy || running || !text.trim()} className="mt-2 rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-40">
          {busy ? "Finding employer pages…" : "Add these jobs"}
        </button>
      </section>

      {msg && <p className={`mt-3 text-sm ${msg.ok ? "text-emerald-800 dark:text-emerald-400" : "text-red-800 dark:text-red-400"}`}>{msg.text}</p>}

      <section className="mt-6">
        <div className="text-base font-medium">Need you ({s?.unresolved.length ?? 0})</div>
        <p className="mt-0.5 text-xs text-muted">LinkedIn jobs auto-apply can&apos;t apply to: Easy Apply jobs (they exist only inside LinkedIn) and jobs LinkedIn hides when signed out. Open them on LinkedIn; for one with an employer page, paste that link on the Job Scanner.</p>
        <div className="mt-2 space-y-1.5">
          {(s?.unresolved ?? []).map((u) => (
            <div key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/30 px-3 py-2 text-sm">
              <div className="min-w-0">
                <a href={u.url} target="_blank" rel="noreferrer" className="hover:underline">
                  <b>{u.company || "LinkedIn"}</b> · {u.title}
                </a>
                <div className="text-xs text-faint">{u.reason}</div>
              </div>
              <button onClick={() => post({ action: "dismiss", ids: [u.id] }).then(load)} className="rounded-md border border-border px-2 py-0.5 text-xs text-muted">Dismiss</button>
            </div>
          ))}
          {!s?.unresolved.length && <p className="text-xs text-faint">Nothing here.</p>}
        </div>
      </section>
    </div>
  );
}
