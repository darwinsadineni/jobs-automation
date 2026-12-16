"use client";

// My resumes (local fork addition): the library the rating picks from for
// every job. Upload, open, check what text the rating reads, delete.
import { useCallback, useEffect, useRef, useState } from "react";

type Entry = { name: string; files: { file: string; ext: string; size: number; modified: string }[]; upload: string | null; readable: boolean; chars: number; applied: number; inUse: number };

const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const pretty = (s: string) => s.replace(/_/g, " ");

export function ResumesView() {
  const [list, setList] = useState<Entry[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [drag, setDrag] = useState(false);
  const [open, setOpen] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/resumes", { cache: "no-store" });
    setList((await r.json()).resumes ?? []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setMsg("");
    const notes: string[] = [];
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.append("file", f);
      if (name.trim() && files.length === 1) fd.append("name", name.trim());
      const r = await fetch("/api/resumes", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      notes.push(r.ok ? `Saved ${pretty(j.name)}${j.warning ? `: ${j.warning}` : ""}` : `${f.name}: ${j.error || "upload failed"}`);
    }
    setMsg(notes.join(" · "));
    setName("");
    if (input.current) input.current.value = "";
    setBusy(false);
    load();
  };

  const remove = async (e: Entry) => {
    if (!confirm(`Delete "${pretty(e.name)}" (${e.files.map((f) => f.file).join(", ")})?`)) return;
    const r = await fetch(`/api/resumes?name=${encodeURIComponent(e.name)}`, { method: "DELETE" });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? `Deleted ${pretty(e.name)}.` : j.error || "delete failed");
    load();
  };

  const toggleText = async (n: string) => {
    if (open[n] !== undefined) {
      setOpen((o) => {
        const c = { ...o };
        delete c[n];
        return c;
      });
      return;
    }
    const r = await fetch(`/api/resumes?text=${encodeURIComponent(n)}`);
    const j = await r.json().catch(() => ({ text: "" }));
    setOpen((o) => ({ ...o, [n]: j.text || "(text comes from the .docx file)" }));
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="font-display text-2xl tracking-tight text-landing">My resumes</h1>
      <p className="mt-1 text-sm text-muted">Every job is rated against all of these, and the best match is the one sent with the application. Keep one file per version (e.g. Data Analyst, Data Scientist, BI Analyst).</p>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void upload(e.dataTransfer.files);
        }}
        className={`mt-5 rounded-2xl border-2 border-dashed p-6 text-center ${drag ? "border-brand bg-brand/5" : "border-border bg-surface/30"}`}
      >
        <div className="text-sm font-medium">Drop resumes here</div>
        <div className="mt-1 text-xs text-muted">PDF, Word (.docx/.doc) or text. Up to 10 MB each.</div>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional), e.g. Jane Doe BI Analyst" className="w-80 rounded-md border border-border bg-surface px-2 py-1.5 text-sm" />
          <button onClick={() => input.current?.click()} disabled={busy} className="rounded-md bg-brand px-4 py-1.5 text-sm text-brand-foreground disabled:opacity-50">
            {busy ? "Uploading…" : "Choose files"}
          </button>
          <input ref={input} type="file" multiple accept=".pdf,.docx,.doc,.txt" className="hidden" onChange={(e) => upload(e.target.files)} />
        </div>
        {msg && <p className="mt-3 text-xs text-muted">{msg}</p>}
      </div>

      <div className="mt-6 space-y-3">
        {list === null && <p className="text-sm text-muted">Loading…</p>}
        {list?.length === 0 && <p className="text-sm text-faint">No resumes yet. Upload at least one.</p>}
        {list?.map((e) => (
          <div key={e.name} className="rounded-xl border border-border bg-surface/30 px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">{pretty(e.name)}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                  {e.files.map((f) => (
                    <span key={f.file} className="rounded bg-surface px-1.5 py-0.5 text-muted" title={`${f.file} · modified ${new Date(f.modified).toLocaleString()}`}>
                      {f.ext.slice(1).toUpperCase()} · {kb(f.size)}
                    </span>
                  ))}
                  {e.readable ? (
                    <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-800 dark:text-emerald-400">used for rating</span>
                  ) : (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-800 dark:text-amber-400">not readable: add a .docx or .txt with the same name</span>
                  )}
                  {!e.upload && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-800 dark:text-amber-400">no PDF/Word file to send</span>}
                </div>
                <div className="mt-1 text-xs text-faint">
                  Sent with {e.applied} application(s){e.inUse ? ` · ${e.inUse} in progress` : ""}
                </div>
              </div>
              <div className="flex gap-2">
                {e.upload && (
                  <a href={`/api/autoapply/resume?name=${encodeURIComponent(e.name)}`} target="_blank" rel="noreferrer" className="rounded-md border border-border px-2.5 py-1 text-xs">
                    Open
                  </a>
                )}
                <button onClick={() => toggleText(e.name)} className="rounded-md border border-border px-2.5 py-1 text-xs">
                  {open[e.name] !== undefined ? "Hide text" : "Text"}
                </button>
                <button onClick={() => remove(e)} className="rounded-md border border-border px-2.5 py-1 text-xs text-muted hover:text-red-800 dark:hover:text-red-400">
                  Delete
                </button>
              </div>
            </div>
            {open[e.name] !== undefined && <pre className="mt-3 max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-surface/50 p-3 text-xs">{open[e.name]}</pre>}
          </div>
        ))}
      </div>
    </div>
  );
}
