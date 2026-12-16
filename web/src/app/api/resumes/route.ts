import { deleteResume, listResumes, resumeText, saveResume } from "@/lib/autoapply/resumes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/resumes            → { resumes }
// GET  /api/resumes?text=NAME  → { text }   (what the rating reads)
// POST multipart: file, name?  → save (PDF text extracted to NAME.txt)
// DELETE /api/resumes?name=NAME
export async function GET(req: Request) {
  const t = new URL(req.url).searchParams.get("text");
  if (t) return Response.json({ text: resumeText(t) });
  return Response.json({ resumes: listResumes() });
}

export async function POST(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Send the file as multipart form data." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file." }, { status: 400 });
  const as = typeof form.get("name") === "string" ? String(form.get("name")) : undefined;
  try {
    const r = await saveResume(file.name, await file.arrayBuffer(), as || undefined);
    return Response.json({ ok: true, ...r, resumes: listResumes() });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  const name = new URL(req.url).searchParams.get("name") || "";
  try {
    const removed = deleteResume(name);
    return Response.json({ ok: true, removed, resumes: listResumes() });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
