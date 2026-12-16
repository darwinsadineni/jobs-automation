import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "@/lib/autoapply/store.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Serve a draft screenshot: {id}.jpg, {id}-before-submit.jpg or {id}-after-submit.jpg.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f]{12}(-before-submit|-after-submit)?$/.test(id)) return new Response("bad id", { status: 400 });
  const file = path.join(autoapplyDir(careerOpsRoot()), "shots", `${id}.jpg`);
  try {
    return new Response(fs.readFileSync(file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
