import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/autoapply/resume?name=Jane_Doe_Data_Analyst → the PDF (or .docx)
// uploaded for an application (local fork addition). Only files in ../resumes.
export async function GET(req: Request) {
  const name = new URL(req.url).searchParams.get("name") || "";
  if (!/^[A-Za-z0-9._ -]{1,120}$/.test(name) || name.includes("..")) return new Response("bad name", { status: 400 });
  const dir = path.resolve(careerOpsRoot(), "..", "resumes");
  for (const [ext, type] of [["pdf", "application/pdf"], ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]] as const) {
    const file = path.join(dir, `${name}.${ext}`);
    if (fs.existsSync(file)) return new Response(fs.readFileSync(file), { headers: { "Content-Type": type, "Content-Disposition": `inline; filename="${name}.${ext}"`, "Cache-Control": "no-store" } });
  }
  return new Response("not found", { status: 404 });
}
