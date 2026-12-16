import { closeMail, findVerificationInBrowser, forgetMail, mailFrame, mailInput, mailStatus, openMail, openVerifyLink, type MailInput } from "@/lib/autoapply/mail-browser";
import { emailStatus } from "@/lib/autoapply/email";
import { readIdentity } from "@/lib/autoapply/profile-answers.mjs";
import { applicationEmail, writeApplicationEmail } from "@/lib/autoapply/application-email.mjs";
import { careerOpsRoot } from "@/lib/career-ops";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/autoapply/mail          → { open, url, title, account, imap, applyEmail }
// GET /api/autoapply/mail?frame=1  → JPEG of the email browser (204 when closed)
export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.get("frame")) {
    const buf = await mailFrame();
    if (!buf) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" } });
  }
  let applyEmail = "";
  let resumeEmail = "";
  let applySource = "none";
  try {
    const id = readIdentity(careerOpsRoot());
    resumeEmail = String(id.resume_email || "");
    const r = applicationEmail(careerOpsRoot(), resumeEmail);
    applyEmail = r.email;
    applySource = r.source;
  } catch {
    /* no profile */
  }
  return Response.json({ ...(await mailStatus()), imap: emailStatus(), applyEmail, applySource, resumeEmail });
}

type Body = (MailInput | { action: "open"; target: string } | { action: "close" } | { action: "forget" } | { action: "test" } | { action: "open-link"; link: string } | { action: "set-apply-email"; email: string }) & Record<string, unknown>;

// POST /api/autoapply/mail
//   {action:"open", target:"gmail"|"outlook"|"yahoo"|"https://…"}
//   {action:"click",x,y} | {action:"scroll",dy} | {action:"type",text} | {action:"key",key} | {action:"back"} | {action:"reload"}
//   {action:"test"}   → newest verification email found in the signed-in Gmail
//   {action:"close"} | {action:"forget"} (deletes the saved sign-in)
export async function POST(req: Request) {
  const body = await readJsonObject<Body>(req);
  if (!body || typeof body.action !== "string") return Response.json({ ok: false, error: "bad request" }, { status: 400 });
  try {
    switch (body.action) {
      case "open":
        return Response.json({ ok: true, ...(await openMail(String(body.target || "gmail"))) });
      case "set-apply-email":
        writeApplicationEmail(careerOpsRoot(), String((body as Record<string, unknown>).email || "").trim() || null);
        return Response.json({ ok: true });
      case "close":
        await closeMail();
        return Response.json({ ok: true });
      case "forget":
        await forgetMail();
        return Response.json({ ok: true });
      case "test":
        return Response.json({ ok: true, latest: await findVerificationInBrowser(Date.now() - 2 * 86_400_000) });
      case "open-link":
        return Response.json({ ok: true, page: await openVerifyLink(String(body.link || "")) });
      default: {
        const ok = await mailInput(body as MailInput);
        return Response.json({ ok }, { status: ok ? 200 : 409 });
      }
    }
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500 });
  }
}
