#!/usr/bin/env node
// txt-to-pdf.mjs: render a plain-text resume as a clean, ATS-friendly PDF.
//
//   node autoapply/txt-to-pdf.mjs resumes/Name.txt [out.pdf]
//
// Text conventions: first line = name, second non-empty line = contact,
// ALL-CAPS lines = section headings, "- " = bullet, "A | B | dates" = entry header.
// Single column, real text (no images), Letter size.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(HERE, '..', 'career-ops', 'package.json'));
const { chromium } = require('playwright');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function textToHtml(text) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim());
  const nonEmpty = lines.filter(Boolean);
  const [name, contact] = nonEmpty;
  let body = '';
  let inList = false;
  const closeList = () => { if (inList) { body += '</ul>'; inList = false; } };
  for (const line of lines.slice(lines.indexOf(contact) + 1)) {
    if (!line) { closeList(); continue; }
    if (/^[A-Z][A-Z &/–-]{3,}$/.test(line)) { closeList(); body += `<h2>${esc(line)}</h2>`; continue; }
    if (line.startsWith('- ')) {
      if (!inList) { body += '<ul>'; inList = true; }
      body += `<li>${esc(line.slice(2))}</li>`;
      continue;
    }
    closeList();
    const parts = line.split(' | ');
    if (parts.length >= 3 && /\d{4}|present/i.test(parts.at(-1))) {
      body += `<div class="entry"><span><b>${esc(parts[0])}</b> | ${esc(parts.slice(1, -1).join(' | '))}</span><span>${esc(parts.at(-1))}</span></div>`;
    } else if (parts.length === 2 && /\d{4}/.test(parts[1])) {
      body += `<div class="entry"><span><b>${esc(parts[0])}</b></span><span>${esc(parts[1])}</span></div>`;
    } else if (/^[^:]{2,40}:\s/.test(line)) {
      const i = line.indexOf(':');
      body += `<p><b>${esc(line.slice(0, i))}:</b>${esc(line.slice(i + 1))}</p>`;
    } else {
      body += `<p>${esc(line)}</p>`;
    }
  }
  closeList();
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}</title><style>
  @page { size: Letter; margin: 0.5in 0.6in; }
  body { font-family: Calibri, Arial, Helvetica, sans-serif; font-size: 10.5pt; color: #111; line-height: 1.3; }
  h1 { font-size: 18pt; margin: 0; text-align: center; letter-spacing: 1px; }
  .contact { text-align: center; font-size: 9.5pt; margin: 2px 0 6px; }
  h2 { font-size: 11pt; border-bottom: 1px solid #333; margin: 10px 0 4px; padding-bottom: 1px; letter-spacing: .5px; }
  .entry { display: flex; justify-content: space-between; margin-top: 6px; }
  p { margin: 1px 0; } ul { margin: 2px 0 2px 16px; padding: 0; } li { margin: 1px 0; }
  </style></head><body><h1>${esc(name)}</h1><div class="contact">${esc(contact)}</div>${body}</body></html>`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, outArg] = process.argv.slice(2);
  if (!input) { console.error('usage: node autoapply/txt-to-pdf.mjs <resume.txt> [out.pdf]'); process.exit(2); }
  const out = outArg || input.replace(/\.txt$/i, '.pdf');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(textToHtml(readFileSync(input, 'utf8')), { waitUntil: 'load' });
  await page.pdf({ path: out, format: 'Letter', printBackground: true, margin: { top: '0.5in', bottom: '0.5in', left: '0.6in', right: '0.6in' } });
  await browser.close();
  console.log(`wrote ${out}`);
}
