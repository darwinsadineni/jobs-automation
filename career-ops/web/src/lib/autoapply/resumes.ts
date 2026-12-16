/**
 * resumes.ts: the candidate's resume library (local fork addition). The
 * files live in Jobs Automation/resumes, the folder the resume picker rates
 * against every posting. One resume = one name (stem): an upload file
 * (.pdf preferred, else .docx/.doc) plus its text (.txt, or read from the
 * .docx). PDFs get a same-named .txt extracted on upload, since the picker
 * cannot read PDFs without poppler.
 */
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { pdfText } from "@/lib/cv/pdf-text.mjs";
import { readQueue } from "./store.mjs";

export const RESUME_EXT = [".pdf", ".docx", ".doc", ".txt"];
const MAX_BYTES = 10 * 1024 * 1024;

export function resumesDir(): string {
  return process.env.AUTOAPPLY_RESUMES_DIR || path.resolve(careerOpsRoot(), "..", "resumes");
}

/** "Jane Doe – Data Analyst (2026).pdf" → "Jane_Doe_Data_Analyst_2026" */
export function safeStem(name: string): string {
  return path
    .parse(name)
    .name.normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

export type ResumeEntry = {
  name: string;
  files: { file: string; ext: string; size: number; modified: string }[];
  upload: string | null; // file sent with applications
  readable: boolean; // the picker has text for it
  chars: number;
  applied: number; // submitted applications that used it
  inUse: number; // jobs in progress / waiting that use it
};

export function listResumes(): ResumeEntry[] {
  const dir = resumesDir();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((f) => RESUME_EXT.includes(path.extname(f).toLowerCase()) && !f.startsWith("."));
  } catch {
    return [];
  }
  const by: Record<string, ResumeEntry> = {};
  for (const f of names) {
    const st = fs.statSync(path.join(dir, f));
    const stem = path.parse(f).name;
    const e = (by[stem] ??= { name: stem, files: [], upload: null, readable: false, chars: 0, applied: 0, inUse: 0 });
    e.files.push({ file: f, ext: path.extname(f).toLowerCase(), size: st.size, modified: st.mtime.toISOString() });
  }
  const q = readQueue(careerOpsRoot()) as { resume?: string; status: string }[];
  for (const e of Object.values(by)) {
    const exts = e.files.map((f) => f.ext);
    e.upload = e.files.find((f) => f.ext === ".pdf")?.file ?? e.files.find((f) => f.ext === ".docx" || f.ext === ".doc")?.file ?? null;
    const txt = e.files.find((f) => f.ext === ".txt");
    e.readable = !!txt || exts.includes(".docx") || exts.includes(".doc");
    e.chars = txt ? fs.readFileSync(path.join(dir, txt.file), "utf8").length : 0;
    e.applied = q.filter((j) => j.resume === e.name && j.status === "submitted").length;
    e.inUse = q.filter((j) => j.resume === e.name && !["submitted", "skipped"].includes(j.status)).length;
  }
  return Object.values(by).sort((a, b) => a.name.localeCompare(b.name));
}

/** Save an uploaded resume; a PDF also gets its text saved as {name}.txt. */
export async function saveResume(fileName: string, bytes: ArrayBuffer, asName?: string): Promise<{ name: string; extracted: boolean; warning?: string }> {
  const ext = path.extname(fileName).toLowerCase();
  if (!RESUME_EXT.includes(ext)) throw new Error("Upload a .pdf, .docx, .doc or .txt file.");
  if (bytes.byteLength > MAX_BYTES) throw new Error("That file is over 10 MB.");
  const name = safeStem(asName || fileName);
  if (!name) throw new Error("Give the resume a name.");
  const dir = resumesDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}${ext}`), Buffer.from(bytes));
  if (ext === ".pdf") {
    try {
      const text = await pdfText(bytes);
      fs.writeFileSync(path.join(dir, `${name}.txt`), text);
      return { name, extracted: true };
    } catch (e) {
      return { name, extracted: false, warning: `Saved, but its text could not be read (${(e as Error).message}). Also upload a .docx or .txt with the same name so it can be rated.` };
    }
  }
  return { name, extracted: ext !== ".pdf" };
}

export function deleteResume(name: string): number {
  const stem = safeStem(name);
  if (!stem || stem !== name) throw new Error("bad resume name");
  const dir = resumesDir();
  let n = 0;
  for (const ext of RESUME_EXT) {
    const f = path.join(dir, `${stem}${ext}`);
    if (fs.existsSync(f)) {
      fs.unlinkSync(f);
      n++;
    }
  }
  return n;
}

export function resumeText(name: string): string {
  const stem = safeStem(name);
  if (stem !== name) return "";
  try {
    return fs.readFileSync(path.join(resumesDir(), `${stem}.txt`), "utf8");
  } catch {
    return "";
  }
}
