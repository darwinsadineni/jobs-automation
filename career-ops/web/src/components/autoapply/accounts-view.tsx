"use client";
// Accounts tab (local fork addition): the candidate accounts auto-apply created
// on career sites (and Workday). Passwords stay in the macOS Keychain and are
// fetched only when Show / Copy is pressed.
import { useCallback, useEffect, useState } from "react";

type Account = { source: "site" | "workday"; site: string; email: string; company?: string; url?: string; createdAt: string; lastUsedAt?: string; verified?: boolean; note?: string };

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/autoapply/accounts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

function Row({ a, reload }: { a: Account; reload: () => void }) {
  const [pw, setPw] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const fetchPw = async () => (await post({ action: "reveal", source: a.source, site: a.site, email: a.email })).password as string;
  const show = async () => {
    setMsg("");
    if (pw) return setPw(null);
    try {
      setPw(await fetchPw());
      setTimeout(() => setPw(null), 30_000); // hide again after 30 s
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const copy = async () => {
    setMsg("");
    try {
      await navigator.clipboard.writeText(pw ?? (await fetchPw()));
      setMsg("Copied");
      setTimeout(() => setMsg(""), 2000);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const remove = async () => {
    if (!confirm(`Forget the ${a.site} account? Its saved password is deleted from your Keychain (the account on the site stays).`)) return;
    await post({ action: "delete", site: a.site, email: a.email }).catch((e) => setMsg((e as Error).message));
    reload();
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface/30 px-3 py-2.5 text-sm">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <a href={a.url || `https://${a.site}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">{a.company || a.site}</a>
          {a.company && <span className="text-xs text-faint">{a.site}</span>}
          {a.source === "workday" && <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted">Workday</span>}
          {a.verified === false && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-300">not verified yet</span>}
        </div>
        <div className="mt-0.5 text-xs text-muted">
          {a.email} · created {when(a.createdAt)}{a.lastUsedAt ? ` · last used ${when(a.lastUsedAt)}` : ""}{a.note ? ` · ${a.note}` : ""}
        </div>
        {pw && <div className="mt-1 select-all font-mono text-sm">{pw}</div>}
      </div>
      <div className="flex items-center gap-1.5">
        {msg && <span className="text-xs text-muted">{msg}</span>}
        <button onClick={show} className="rounded-md border border-border px-2.5 py-1 text-xs">{pw ? "Hide" : "Show password"}</button>
        <button onClick={copy} className="rounded-md border border-border px-2.5 py-1 text-xs">Copy</button>
        {a.source === "site" && <button onClick={remove} className="rounded-md border border-border px-2.5 py-1 text-xs text-muted">Forget</button>}
      </div>
    </div>
  );
}

export function AccountsView() {
  const [list, setList] = useState<Account[] | null>(null);
  const [form, setForm] = useState({ site: "", email: "", password: "", note: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => {
    try {
      setList((await (await fetch("/api/autoapply/accounts", { cache: "no-store" })).json()).accounts);
    } catch {
      /* restarting */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const r = await post({ action: "add", ...form });
      setMsg({ ok: true, text: `Saved the ${r.site} account.` });
      setForm({ site: "", email: "", password: "", note: "" });
      void load();
    } catch (er) {
      setMsg({ ok: false, text: (er as Error).message });
    }
  };
  const shown = (list ?? []).filter((a) => !q || `${a.site} ${a.company ?? ""} ${a.email}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="font-display text-2xl tracking-tight text-landing">Accounts</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Career-site accounts auto-apply created for your applications, newest first. When a site asks for an account, auto-apply creates one with your application email and a strong random password, verifies it from your email, and signs in with it next time. Passwords are kept in your Mac&apos;s Keychain, not in any file; this page fetches one only when you press Show or Copy.
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <div className="text-base font-medium">Saved accounts ({list?.length ?? 0})</div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search site, company or email" aria-label="Search accounts" className="w-64 rounded-md border border-border bg-surface px-2 py-1 text-sm" />
      </div>
      <div className="mt-2 space-y-1.5">
        {shown.map((a) => <Row key={`${a.source}|${a.site}|${a.email}`} a={a} reload={load} />)}
        {list && !shown.length && <p className="text-xs text-faint">{list.length ? "No account matches." : "No accounts yet. They appear here as auto-apply creates them."}</p>}
        {!list && <p className="text-xs text-faint">Loading…</p>}
      </div>

      <form onSubmit={add} className="mt-8 rounded-2xl border border-border bg-surface/30 p-4 text-sm">
        <div className="font-medium">Add an account you made yourself</div>
        <p className="mt-0.5 text-xs text-muted">So auto-apply can sign in with it (for example after you reset a password on the site).</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <input required value={form.site} onChange={(e) => setForm({ ...form, site: e.target.value })} placeholder="Site, e.g. careers.example.com" aria-label="Site" className="rounded-md border border-border bg-surface px-2 py-1.5" />
          <input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Email used on the site" aria-label="Email" className="rounded-md border border-border bg-surface px-2 py-1.5" />
          <input required type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Password" aria-label="Password" className="rounded-md border border-border bg-surface px-2 py-1.5" />
          <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Note (optional)" aria-label="Note" className="rounded-md border border-border bg-surface px-2 py-1.5" />
        </div>
        <button className="mt-3 rounded-md bg-brand px-4 py-1.5 text-sm font-medium text-brand-foreground">Save account</button>
        {msg && <p className={`mt-2 text-sm ${msg.ok ? "text-emerald-800 dark:text-emerald-400" : "text-red-800 dark:text-red-400"}`}>{msg.text}</p>}
      </form>
    </div>
  );
}
