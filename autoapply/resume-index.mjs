#!/usr/bin/env node
// resume-index.mjs: extract text from every resume in ../resumes and cache it.
//
//   node autoapply/resume-index.mjs            build/refresh the index, print a summary
//   node autoapply/resume-index.mjs --json     print the index as JSON
//
// .docx/.doc/.rtf/.odt/.txt via macOS `textutil` (built in).
// .pdf via `pdftotext` when installed (brew install poppler); otherwise skipped
// with a warning. Re-extracts only files whose size or mtime changed.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RESUMES_DIR = process.env.AUTOAPPLY_RESUMES_DIR || path.resolve(HERE, '..', 'resumes');
const INDEX_FILE = path.join(HERE, 'data', 'resume-index.json');

const TEXTUTIL_EXT = new Set(['.docx', '.doc', '.rtf', '.odt', '.txt']);

function hasCommand(cmd) {
  try {
    execFileSync('/usr/bin/which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  if (TEXTUTIL_EXT.has(ext)) {
    // A .txt that is really a zipped .docx (starts with "PK") still converts
    // through textutil once it is told the real format.
    if (ext === '.txt' && readFileSync(file).subarray(0, 2).toString() === 'PK') {
      return execFileSync('/usr/bin/textutil', ['-format', 'docx', '-convert', 'txt', '-stdout', file], { encoding: 'utf8' });
    }
    if (ext === '.txt') return readFileSync(file, 'utf8');
    return execFileSync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], { encoding: 'utf8' });
  }
  if (ext === '.pdf') {
    if (!hasCommand('pdftotext')) throw new Error('pdftotext not installed (brew install poppler), or save this resume as .docx');
    return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  }
  throw new Error(`unsupported file type ${ext}`);
}

function loadIndex() {
  try {
    return JSON.parse(readFileSync(INDEX_FILE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { resumes: {} };
    throw new Error(`resume index is unreadable (${INDEX_FILE}): ${e.message}`);
  }
}

/** Build or refresh the index. Returns { resumes: { [file]: {...} }, errors: [] }. */
export function buildIndex() {
  if (!existsSync(RESUMES_DIR)) throw new Error(`resumes folder not found: ${RESUMES_DIR}`);
  const prev = loadIndex();
  const next = { resumes: {}, errors: [] };
  const files = readdirSync(RESUMES_DIR).filter((f) => !f.startsWith('.') && !f.startsWith('~$'));
  for (const name of files) {
    const full = path.join(RESUMES_DIR, name);
    const st = statSync(full);
    if (!st.isFile()) continue;
    const old = prev.resumes?.[name];
    if (old && old.size === st.size && old.mtimeMs === st.mtimeMs && old.text) {
      next.resumes[name] = old;
      continue;
    }
    try {
      const text = extractText(full).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
      if (text.length < 200) throw new Error('extracted under 200 characters; the file may be an image or empty');
      next.resumes[name] = { file: full, size: st.size, mtimeMs: st.mtimeMs, chars: text.length, text };
    } catch (e) {
      // Unreadable but uploadable (e.g. a PDF without pdftotext): keep it as the
      // upload file; its text must come from a same-named .txt/.docx.
      if (['.pdf', '.docx'].includes(path.extname(name).toLowerCase())) {
        next.resumes[name] = { file: full, size: st.size, mtimeMs: st.mtimeMs, chars: 0, text: '', unreadable: e.message };
      } else {
        next.errors.push({ file: name, error: e.message });
      }
    }
  }
  // One resume per base name: Data_Analyst.txt + Data_Analyst.docx is one
  // resume. Text comes from whichever extracted; the upload file is the
  // .pdf (preferred) or .docx. A resume with only a .txt has upload: null.
  const byStem = {};
  for (const [name, entry] of Object.entries(next.resumes)) {
    const stem = path.parse(name).name;
    const ext = path.extname(name).toLowerCase();
    const cur = byStem[stem] || { name: stem, text: '', chars: 0, upload: null, sources: [] };
    cur.sources.push(name);
    if (entry.chars > cur.chars) Object.assign(cur, { text: entry.text, chars: entry.chars });
    if (ext === '.pdf' || (ext === '.docx' && !(cur.upload || '').endsWith('.pdf'))) cur.upload = entry.file;
    byStem[stem] = cur;
  }
  for (const [stem, r] of Object.entries(byStem)) {
    if (!r.chars) {
      next.errors.push({ file: stem, error: 'no readable text: add a same-named .txt or .docx (or brew install poppler for PDFs)' });
      delete byStem[stem];
    }
  }
  next.byStem = byStem;
  mkdirSync(path.dirname(INDEX_FILE), { recursive: true });
  writeFileSync(INDEX_FILE, JSON.stringify({ resumes: next.resumes }, null, 1));
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const idx = buildIndex();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(idx, null, 1));
  } else {
    const names = Object.keys(idx.byStem);
    console.log(`Indexed ${names.length} resume(s) from ${RESUMES_DIR}`);
    for (const n of names) {
      const r = idx.byStem[n];
      console.log(`  ✓ ${n} (${r.chars} chars) upload: ${r.upload ? path.basename(r.upload) : 'MISSING, add a .pdf or .docx with this name'}`);
    }
    for (const e of idx.errors) console.log(`  ✗ ${e.file}: ${e.error}`);
    if (names.length === 0) console.log('  Put .docx (or .pdf with poppler installed) resumes in that folder.');
  }
}
