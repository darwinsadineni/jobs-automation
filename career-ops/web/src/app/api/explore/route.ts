import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { employerRequest, CHINA_PRESET } from "@/lib/employer-preset.mjs";
import { runEmployerDiscovery } from "@/lib/core/employer-discovery.mjs";
import { runDiscovery } from "@/lib/core/scan";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { buildKnown, hideReason, parseHistoryAdded, parsePipelineEntries, parseTrackerEntries } from "@/lib/known-jobs.mjs";
import { parseExplorePatch, DEFAULT_FILTERS, type DiscoveredOffer, type ScanEvent } from "@/lib/explore";
import { scannerMissingBody, SCANNER_MISSING_STATUS } from "@/lib/explore-error.mjs";
import { readJsonObject } from "@/lib/json-body";

// Discovery is HTTP-bound across many ATS boards; give it room. It is FREE —
// zero LLM tokens (the scanner only does HTTP + JSON, and --dry-run writes nothing).
export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Everything the candidate already has: pipeline inbox, tracker, auto-apply
 *  queue, and postings an earlier scan added (local fork addition). */
async function loadKnownJobs() {
  const root = careerOpsRoot();
  const read = (rel: string) => {
    try {
      return fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      return "";
    }
  };
  let queue: { url: string; company: string; title: string }[] = [];
  try {
    const q = JSON.parse(read("data/autoapply/queue.json") || "[]");
    queue = Array.isArray(q) ? q : q.jobs || [];
  } catch {
    /* no queue yet */
  }
  const { normalizeUrl } = (await import(/* webpackIgnore: true */ pathToFileURL(rootScript("url-key")).href)) as { normalizeUrl: (u: string) => string };
  const known = buildKnown([parsePipelineEntries(read("data/pipeline.md")), parseTrackerEntries(read("data/applications.md")), parseHistoryAdded(read("data/scan-history.tsv")), queue], normalizeUrl);
  return { known, normalize: normalizeUrl };
}

export async function POST(req: NextRequest) {
  const body = (await readJsonObject(req)) ?? {};

  const employer = body.preset === CHINA_PRESET;
  // Validate the raw source selection before the forgiving legacy filter codec.
  if (body.preset && !employer) return Response.json({ error: "Unknown discovery preset." }, { status: 400 });
  if (employer) {
    try { employerRequest(body); }
    catch (e) { return Response.json({ error: e instanceof Error ? e.message : "Invalid sources" }, { status: 400 }); }
  }
  const filters = parseExplorePatch(body, DEFAULT_FILTERS);

  // Guard: a data-only checkout (or pre-onboarding) has no scanner. Fail soft.
  // The body carries an explicit code because 400 is a shared channel: the
  // client cannot tell this apart from a malformed request by status alone.
  if (!fs.existsSync(rootScript(employer ? "scan" : "scan-ats-full"))) {
    return Response.json(scannerMissingBody(), { status: SCANNER_MISSING_STATUS });
  }

  const abort = new AbortController();
  req.signal.addEventListener("abort", () => abort.abort(), { once: true });
  if (req.signal.aborted) abort.abort();
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const write = (obj: unknown) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        } catch {
          /* stream closed */
        }
      };
      // Hide postings the candidate already has, and anything outside the
      // "posted within" window (the scanner's own cut is not trusted alone).
      const kj = await loadKnownJobs().catch(() => null);
      const window = employer ? 0 : filters.sinceDays;
      const hidden = { known: 0, stale: 0, undated: 0 };
      const keep = (o: DiscoveredOffer) => {
        if (!kj) return true;
        const why = hideReason(o, kj.known, { sinceDays: window, normalize: kj.normalize }) as keyof typeof hidden | null;
        if (why) hidden[why]++;
        return !why;
      };
      const send = (obj: unknown) => {
        const ev = obj as ScanEvent;
        if (ev && ev.kind === "offer" && !keep(ev.offer)) return;
        if (ev && ev.kind === "done") {
          // Offers were already counted when streamed; re-filter without recounting.
          const snapshot = { ...hidden };
          const kept = ev.offers.filter(keep);
          Object.assign(hidden, snapshot);
          write({ kind: "log", line: `Hidden: ${hidden.known} you already have, ${hidden.stale + hidden.undated} outside the last ${window} day(s).` });
          write({ ...ev, offers: kept, count: kept.length });
          return;
        }
        write(obj);
      };
      send({ kind: "start", ats: employer ? filters.employers ?? [] : filters.ats, sinceDays: employer ? 0 : filters.sinceDays, limit: employer ? 0 : filters.limitPerAts, free: true } satisfies ScanEvent);
      let offers: DiscoveredOffer[] = [];
      try {
        offers = employer
          ? await runEmployerDiscovery(body, { codeRoot: path.dirname(rootScript("scan")), signal: abort.signal, onEvent: (e: ScanEvent) => send(e) })
          : await runDiscovery(filters, (e: ScanEvent) => send(e));
      } catch (err) {
        send({ kind: "error", message: err instanceof Error ? err.message : "discovery failed" } satisfies ScanEvent);
      }
      send({ kind: "done", count: offers.length, offers, cost: { tokens: 0, usd: 0 } } satisfies ScanEvent);
      controller.close();
    },
    cancel() { abort.abort(); },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
