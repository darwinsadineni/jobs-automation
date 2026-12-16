/**
 * cover.ts: cover letters for forms that ask for one (local fork addition).
 * The text is drafted by the planner from the picked resume, shown and
 * editable on the review card, and rendered to a one-page PDF on demand.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import type { Frame } from "playwright-core";
import type { ApplyField } from "@/lib/apply/extract";

export const COVER_FIELD_ID = "__cover_letter";
type FileMeta = { type: string; label: string; nativeId?: string; nativeName?: string };
const fileKey = (f: FileMeta) => `${f.label || ""} ${f.nativeId || ""} ${f.nativeName || ""}`;
/** Greenhouse labels every upload "Attach"; its input id (resume / cover_letter) tells them apart. */
export const isCoverField = (f: FileMeta) => f.type === "file" && /cover[\s_-]*letter|motivation[\s_-]*letter/i.test(fileKey(f));
export const isResumeField = (f: FileMeta) => f.type === "file" && !isCoverField(f) && /resume|r[eé]sum[eé]|\bcv\b/i.test(fileKey(f));

/** Attach the resume to resume inputs the generic filler missed (label "Attach"). */
export async function attachResume(frame: Frame, fields: ApplyField[], file: string, uploadName: string): Promise<boolean> {
  let any = false;
  for (const f of fields) {
    if (!isResumeField(f)) continue;
    try {
      const loc = frame.locator(`[data-co-field="${f.id}"]`).first();
      const has = await loc.evaluate((el) => !!(el as HTMLInputElement).files?.length).catch(() => false);
      if (!has) await loc.setInputFiles({ name: uploadName, mimeType: file.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: fs.readFileSync(file) });
      any = true;
    } catch {
      /* leave for the candidate */
    }
  }
  if (any) return true;
  // No field labelled resume / CV (a styled "Select File" button): use the file
  // input whose surroundings mention resume / CV, or the only one on the page.
  try {
    const inputs = frame.locator('input[type="file"]');
    const n = await inputs.count();
    let pick = -1;
    for (let i = 0; i < n && pick < 0; i++) {
      const near = await inputs.nth(i).evaluate((el) => {
        let a: Element | null = el;
        for (let k = 0; a && k < 5; k++, a = a.parentElement) {
          const t = (a as HTMLElement).innerText || "";
          if (t.length > 600) break;
          if (/cover letter|motivation letter/i.test(t) && !/resume|résumé|\bcv\b/i.test(t)) return "cover";
          if (/resume|résumé|\bcv\b|curriculum/i.test(t)) return "resume";
        }
        return "";
      });
      if (near === "resume") pick = i;
    }
    if (pick < 0 && n === 1) pick = 0;
    if (pick >= 0) {
      const loc = inputs.nth(pick);
      const has = await loc.evaluate((el) => !!(el as HTMLInputElement).files?.length).catch(() => false);
      if (!has) await loc.setInputFiles({ name: uploadName, mimeType: file.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: fs.readFileSync(file) });
      return true;
    }
  } catch {
    /* leave for the candidate */
  }
  return false;
}

/** Pseudo-field handed to the planner to draft the letter text. */
export function coverPromptField(company: string, title: string): ApplyField {
  return {
    id: COVER_FIELD_ID,
    type: "textarea",
    required: true,
    label: `Cover letter for "${title}" at ${company || "this company"}: 3 short paragraphs, 180-280 words, plain text, first person, concrete achievements from the CV only, no placeholders or brackets, no date or address block, end with "Sincerely," and the candidate's full name on the next line`,
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function headless(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true });
  } catch {
    return await chromium.launch({ headless: true, channel: "chrome" });
  }
}

export async function renderCoverPdf(text: string, candidate: { name: string; email?: string; phone?: string }, out: string): Promise<string> {
  const paras = text.trim().split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: Letter; margin: 0.9in 1in; }
    body { font-family: Calibri, Arial, Helvetica, sans-serif; font-size: 11pt; line-height: 1.45; color: #111; }
    .h { font-size: 16pt; font-weight: 700; margin: 0; } .c { color: #444; font-size: 10pt; margin: 2px 0 22px; }
    p { margin: 0 0 11px; }
  </style></head><body><div class="h">${esc(candidate.name)}</div><div class="c">${esc([candidate.email, candidate.phone].filter(Boolean).join(" | "))}</div>${paras.map((p) => `<p>${esc(p)}</p>`).join("")}</body></html>`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const b = await headless();
  try {
    const page = await b.newPage();
    await page.setContent(html, { waitUntil: "load" });
    await page.pdf({ path: out, format: "Letter", printBackground: true });
  } finally {
    await b.close();
  }
  return out;
}

/** Attach the cover PDF to every cover-letter file input on the form. */
export async function attachCover(frame: Frame, fields: ApplyField[], pdf: string, uploadName: string): Promise<boolean> {
  let any = false;
  for (const f of fields) {
    if (!isCoverField(f)) continue;
    try {
      await frame.locator(`[data-co-field="${f.id}"]`).first().setInputFiles({ name: uploadName, mimeType: "application/pdf", buffer: fs.readFileSync(pdf) });
      any = true;
    } catch {
      /* leave for the candidate */
    }
  }
  return any;
}
