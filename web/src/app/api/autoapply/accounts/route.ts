import { addAccount, deleteAccount, listAccounts, revealPassword } from "@/lib/autoapply/accounts";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/autoapply/accounts  → { accounts: [...] } (never passwords)
export async function GET() {
  return Response.json({ accounts: listAccounts() });
}

// POST {action:"reveal", source, site, email}      → { password } from the Keychain
//      {action:"add", site, email, password, note}   save an account you made
//      {action:"delete", site, email}                forget a site account
export async function POST(req: Request) {
  const body = await readJsonObject<{ action?: string; source?: string; site?: string; email?: string; password?: string; note?: string }>(req);
  if (!body) return Response.json({ error: "bad request" }, { status: 400 });
  try {
    switch (body.action) {
      case "reveal": {
        const pw = revealPassword(String(body.source || "site"), String(body.site || ""), String(body.email || ""));
        if (!pw) return Response.json({ error: "No password saved for this account." }, { status: 404 });
        return Response.json({ password: pw }, { headers: { "Cache-Control": "no-store" } });
      }
      case "add":
        return Response.json({ ok: true, ...addAccount(String(body.site || ""), String(body.email || ""), String(body.password || ""), String(body.note || "")) });
      case "delete":
        deleteAccount(String(body.site || ""), String(body.email || ""));
        return Response.json({ ok: true });
      default:
        return Response.json({ error: `unknown action ${body.action}` }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
