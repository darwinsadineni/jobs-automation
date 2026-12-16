"use client";

// Sidebar status for the background auto-apply run (local fork addition):
// visible on every page while a job is being filled or submitted.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

type Live = { job: { company: string; title: string; phase: string } | null; runner?: { running: boolean; done: number; total: number } };

export function AutoapplyPill() {
  const [live, setLive] = useState<Live | null>(null);
  // The Auto apply page shows (and polls) the same thing itself.
  const onAutoapply = (usePathname() || "").startsWith("/autoapply");
  useEffect(() => {
    if (onAutoapply) return;
    let stop = false;
    const poll = async () => {
      if (document.hidden) return; // nobody is looking: don't ask the server
      try {
        const r = await fetch("/api/autoapply/live?since=9999", { cache: "no-store" });
        if (!stop && r.ok) setLive(await r.json());
      } catch {
        /* ignore */
      }
    };
    poll();
    const t = setInterval(poll, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [onAutoapply]);
  if (onAutoapply || !live || (!live.job && !live.runner?.running)) return null;
  return (
    <Link href="/autoapply" className="mt-4 block rounded-xl border border-brand/40 bg-brand-soft px-3 py-2 text-xs text-brand-text hover:bg-brand/15">
      <div className="flex items-center gap-1.5 font-medium">
        <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-red-500" />
        Auto-apply {live.runner?.running ? `${live.runner.done}/${live.runner.total}` : "working"}
      </div>
      {live.job ? (
        <div className="mt-0.5 truncate text-muted" title={`${live.job.company}: ${live.job.phase}`}>
          {live.job.company}: {live.job.phase}
        </div>
      ) : (
        <div className="mt-0.5 text-muted">Waiting before the next job…</div>
      )}
    </Link>
  );
}
