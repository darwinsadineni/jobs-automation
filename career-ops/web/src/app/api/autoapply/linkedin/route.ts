import { dismissUnresolved, importLinkedInAlerts, importLinkedInText, linkedInState } from "@/lib/autoapply/linkedin-alerts";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/autoapply/linkedin  → { lastCheckAt, unresolved, lastResult, mailbox, busy }
export async function GET() {
  return Response.json(linkedInState());
}

// POST {action:"check"}                 read new LinkedIn alert emails (background)
//      {action:"paste", text}            import a pasted alert email / job links
//      {action:"dismiss", ids:[...]}     drop items from the "needs you" list
export async function POST(req: Request) {
  const body = await readJsonObject<{ action?: string; text?: string; ids?: string[] }>(req);
  if (!body) return Response.json({ error: "bad request" }, { status: 400 });
  try {
    switch (body.action) {
      case "check":
        void importLinkedInAlerts().catch(() => {});
        return Response.json({ ok: true, started: true });
      case "paste":
        return Response.json({ ok: true, ...(await importLinkedInText(String(body.text || ""))) });
      case "dismiss":
        dismissUnresolved(Array.isArray(body.ids) ? body.ids.map(String) : []);
        return Response.json({ ok: true });
      default:
        return Response.json({ error: `unknown action ${body.action}` }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
