import { liveFrame, liveInput, liveStatus, type LiveInput } from "@/lib/autoapply/live";
import { runnerState } from "@/lib/autoapply/runner";
import { ensureAutopilotTimer } from "@/lib/autoapply/autopilot";

// Every page polls this route (sidebar pill), so the 6-hour timer starts with the app.
ensureAutopilotTimer();
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/autoapply/live            → { job, watching, log, runner, busy }
// GET /api/autoapply/live?frame=1    → JPEG of the page being driven (204 when none)
export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.get("frame")) {
    const buf = await liveFrame();
    if (!buf) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" } });
  }
  const since = url.searchParams.get("since") || undefined;
  return Response.json({ ...liveStatus(since), runner: runnerState(), busy: globalThis.__coAutoapplyBusy ?? null });
}

// POST /api/autoapply/live {action:"click",x,y} | {action:"scroll",dy} | {action:"type",text} | {action:"key",key}
// Lets the candidate interact with the in-UI browser view (e.g. a captcha or an
// unexpected popup). Only ever reaches the page auto-apply already has open.
export async function POST(req: Request) {
  const body = await readJsonObject<LiveInput>(req);
  if (!body) return Response.json({ ok: false, error: "bad request" }, { status: 400 });
  try {
    const ok = await liveInput(body);
    return Response.json({ ok }, { status: ok ? 200 : 409 });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message.slice(0, 200) }, { status: 500 });
  }
}
