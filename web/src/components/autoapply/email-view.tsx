"use client";
// Email tab (local fork addition): sign in to your mailbox in a browser shown
// inside the UI. Auto-apply reads verification codes from it.
import { useCallback, useEffect, useRef, useState } from "react";

type Status = {
  open: boolean;
  url: string;
  title: string;
  account: { provider: string; email: string; signedInAt: string } | null;
  imap: { connected: boolean; email: string; host: string };
  applyEmail: string;
  applySource: "set" | "mailbox" | "imap" | "profile" | "none";
  blocked?: "google" | null;
  resumeEmail: string;
};

async function mail(body: Record<string, unknown>) {
  const r = await fetch("/api/autoapply/mail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && j.error) throw new Error(j.error);
  return j;
}
async function api(body: Record<string, unknown>) {
  const r = await fetch("/api/autoapply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const PROVIDER_NAME: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo Mail" };

export function EmailView() {
  const [s, setS] = useState<Status | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [url, setUrl] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/autoapply/mail", { cache: "no-store" });
      setS(await r.json());
    } catch {
      /* server restarting */
    }
  }, []);
  useEffect(() => {
    void load();
    // Nobody is looking while the tab is hidden: don't ask the server.
    const a = setInterval(() => {
      if (!document.hidden) void load();
    }, 3000);
    const b = setInterval(() => {
      if (!document.hidden) setTick((t) => t + 1);
    }, 700);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [load]);

  const run = async (label: string, body: Record<string, unknown>) => {
    setBusy(label);
    setMsg("");
    try {
      const r = await mail(body);
      if (body.action === "test") {
        const f = r.latest;
        setMsg(f ? `Newest verification email: "${f.subject}" from ${f.from}${f.code ? `, code ${f.code}` : ""}${f.link ? ", with a verify link" : ""}.` : "Signed in; no verification emails in the last 2 days.");
      }
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy("");
      void load();
      setTick((t) => t + 1);
    }
  };

  const acc = s?.account;
  const mismatch = acc?.email && s?.applyEmail && acc.email.toLowerCase() !== s.applyEmail.toLowerCase();
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <h1 className="text-xl font-semibold">Email</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Sign in to your email here once. Auto-apply uses this mailbox for verification codes employers send while you apply. The browser runs hidden on this Mac and is shown below; the sign-in is saved on this Mac only. It only reads mail: nothing is sent, moved or deleted.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface/30 px-4 py-3 text-sm">
        {acc ? (
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs text-emerald-800 dark:text-emerald-400">
            Signed in: {PROVIDER_NAME[acc.provider] ?? acc.provider}{acc.email ? ` · ${acc.email}` : ""}
          </span>
        ) : (
          <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-xs text-amber-800 dark:text-amber-400">Not signed in</span>
        )}
        {acc && acc.provider !== "gmail" && <span className="text-xs text-amber-800 dark:text-amber-400">Reading codes automatically works with Gmail; for {PROVIDER_NAME[acc.provider] ?? acc.provider} connect with an app password below.</span>}
        {s?.imap.connected && <span className="text-xs text-muted">IMAP connected: {s.imap.email}</span>}
      </div>
      {s?.blocked === "google" && (
        <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-400">
          <b>Google blocked this sign-in.</b> Google doesn&apos;t allow signing in to Gmail from an automated browser (&quot;This browser or app may not be secure&quot;). Connect Gmail with an <b>app password</b> instead (below): it&apos;s Google&apos;s supported way for tools like this, and codes are read without any browser.
        </div>
      )}
      {s && !acc && !s.imap.connected && <ImapPanel status={s.imap} reload={load} prominent />}
      {s && <ApplyEmailPanel s={s} reload={load} />}
      {mismatch && (
        <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-400">
          You are signed in as {acc?.email}, but applications use {s?.applyEmail}. Verification codes go to the address on the application, so they won&apos;t reach this inbox. Use the signed-in address for applications (below), or sign in with {s?.applyEmail}.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {Object.entries(PROVIDER_NAME).map(([k, v]) => (
          <button key={k} onClick={() => run(k, { action: "open", target: k })} disabled={!!busy} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface disabled:opacity-50">
            {busy === k ? "Opening…" : `Open ${v}`}
          </button>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) void run("url", { action: "open", target: url.trim().startsWith("http") ? url.trim() : `https://${url.trim()}` });
          }}
          className="flex min-w-[240px] flex-1 gap-2"
        >
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={s?.url || "Other webmail address (https://…)"} className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-sm" />
          <button type="submit" disabled={!!busy || !url.trim()} className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50">Go</button>
        </form>
      </div>

      {s?.open ? (
        <div className="mt-3 overflow-hidden rounded-xl border border-border">
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface/50 px-3 py-1.5 text-xs">
            <button onClick={() => run("back", { action: "back" })} className="rounded border border-border px-2 py-0.5">← Back</button>
            <button onClick={() => run("reload", { action: "reload" })} className="rounded border border-border px-2 py-0.5">Reload</button>
            <span className="min-w-0 flex-1 truncate text-faint">{s.title || s.url}</span>
            <button onClick={() => run("close", { action: "close" })} className="rounded border border-border px-2 py-0.5 text-muted">Close browser</button>
          </div>
          <MailScreen tick={tick} onInput={() => setTick((t) => t + 1)} />
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted">
          {acc ? "Browser closed. Your sign-in is saved; open your inbox to look at it." : "Click Open Gmail (or your provider) and sign in inside the view that appears."}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={() => run("test", { action: "test" })} disabled={!!busy || acc?.provider !== "gmail"} className="rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50">
          {busy === "test" ? "Checking…" : "Check for a code now"}
        </button>
        {acc && (
          <button
            onClick={() => {
              if (confirm("Forget this sign-in? The saved browser session is deleted from this Mac.")) void run("forget", { action: "forget" });
            }}
            disabled={!!busy}
            className="rounded-md border border-border px-3 py-1.5 text-sm text-muted"
          >
            Sign out here
          </button>
        )}
      </div>
      {msg && <p className="mt-2 text-sm text-muted">{msg}</p>}

      {(acc || s?.imap.connected) && <ImapPanel status={s?.imap} reload={load} />}
    </div>
  );
}

const SOURCE: Record<Status["applySource"], string> = {
  set: "set by you",
  mailbox: "the mailbox signed in here",
  imap: "the mailbox connected with an app password",
  profile: "the email on your resume",
  none: "not set",
};

/** Which email goes on application forms; the resume files keep their own. */
function ApplyEmailPanel({ s, reload }: { s: Status; reload: () => void }) {
  const [val, setVal] = useState("");
  const [msg, setMsg] = useState("");
  const save = async (email: string) => {
    setMsg("");
    try {
      await mail({ action: "set-apply-email", email });
      setVal("");
      setMsg(email ? "Saved. New applications use this email." : "Cleared.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      reload();
    }
  };
  const signedIn = s.account?.email;
  return (
    <div className="mt-3 rounded-xl border border-border bg-surface/30 px-4 py-3 text-sm">
      <div className="font-medium">Email used on applications</div>
      <div className="mt-1">
        <b>{s.applyEmail || "—"}</b> <span className="text-xs text-faint">({SOURCE[s.applySource]})</span>
      </div>
      <p className="mt-0.5 text-xs text-muted">
        Typed into every application form and put on cover letters; employers send verification codes and replies here. Your resume files are not changed{s.resumeEmail ? <> and keep <b>{s.resumeEmail}</b></> : null}.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input value={val} onChange={(e) => setVal(e.target.value)} placeholder="another@email.com" className="min-w-[220px] flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-sm" aria-label="Email for applications" />
        <button onClick={() => save(val.trim())} disabled={!val.trim()} className="rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-40">Use this email</button>
        {signedIn && signedIn !== s.applyEmail && (
          <button onClick={() => save(signedIn)} className="rounded-md border border-border px-3 py-1.5 text-sm">Use {signedIn}</button>
        )}
        {s.applySource === "set" && (
          <button onClick={() => save("")} className="rounded-md border border-border px-3 py-1.5 text-sm text-muted">Reset</button>
        )}
      </div>
      {msg && <p className="mt-1.5 text-xs text-muted">{msg}</p>}
    </div>
  );
}

function MailScreen({ tick, onInput }: { tick: number; onInput: () => void }) {
  const [focused, setFocused] = useState(false);
  const send = async (body: Record<string, unknown>) => {
    try {
      await mail(body);
    } catch {
      /* ignore */
    }
    onInput();
  };
  const wheelAcc = useRef(0);
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <div>
      <div
        tabIndex={0}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text");
          if (text) void send({ action: "type", text });
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") return; // handled by onPaste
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
          src={`/api/autoapply/mail?frame=1&t=${tick}`}
          alt="Your email, shown from the hidden browser"
          draggable={false}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            void send({ action: "click", x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
          }}
          className="block h-auto w-full select-none"
        />
      </div>
      <div className="px-3 py-1.5 text-[11px] text-faint">
        {focused ? "Typing (and ⌘V paste) goes to the page. Click outside the view to stop." : "Click the view, then type. Scroll to move the page."}
      </div>
    </div>
  );
}

function ImapPanel({ status, reload, prominent = false }: { status?: Status["imap"]; reload: () => void; prominent?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [host, setHost] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const connect = async () => {
    setBusy(true);
    setMsg("");
    try {
      await api({ action: "email-connect", email, password, host: host || undefined });
      setPassword("");
      setMsg("Connected. Codes are read from this mailbox first.");
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className={`${prominent ? "mt-3 border-brand/50" : "mt-8 border-border"} max-w-2xl rounded-2xl border bg-surface/30 p-4`} open={prominent || !!status?.connected}>
      <summary className="cursor-pointer text-sm font-medium">{prominent ? "Connect Gmail with an app password (recommended)" : "Or connect with an app password (IMAP)"}{status?.connected ? ` · connected: ${status.email}` : ""}</summary>
      {!status?.connected && (
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
          <li>Turn on <b>2-Step Verification</b> for the Google account: <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer" className="text-brand-text hover:underline">myaccount.google.com/signinoptions/twosv</a>.</li>
          <li>Create an app password: <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="text-brand-text hover:underline">myaccount.google.com/apppasswords</a>. Name it &quot;career-ops&quot;; Google shows a 16-letter password once.</li>
          <li>Enter that Gmail address and the 16-letter password below and click Connect.</li>
        </ol>
      )}
      <p className="mt-2 text-xs text-muted">
        Works with Gmail, Outlook, Yahoo and others, with no browser. The password is stored in your Mac&apos;s Keychain, never in a file, and can be revoked any time on the same Google page. Read-only: nothing is sent, moved or deleted. Once connected, this address is used on applications unless you set another.
      </p>
      {status?.connected ? (
        <button onClick={async () => { await api({ action: "email-disconnect" }); reload(); }} className="mt-3 rounded-md border border-border px-3 py-1.5 text-sm text-muted">Disconnect</button>
      ) : (
        <div className="mt-3 grid gap-2">
          <input className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm" placeholder="you@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm" type="password" placeholder="App password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <input className="rounded-md border border-border bg-surface px-2 py-1.5 text-sm" placeholder="IMAP server (optional, e.g. imap.gmail.com)" value={host} onChange={(e) => setHost(e.target.value)} />
          <button onClick={connect} disabled={busy || !email || !password} className="justify-self-start rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground disabled:opacity-50">{busy ? "Connecting…" : "Connect"}</button>
        </div>
      )}
      {msg && <p className="mt-3 text-xs text-muted">{msg}</p>}
    </details>
  );
}
