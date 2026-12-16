#!/usr/bin/env node
// pick-resume.mjs: choose the best resume for a job description.
//
//   node autoapply/pick-resume.mjs <jd-file> [--title "Job Title"] [--json]
//
// Deterministic, no AI cost: skills extracted from the JD by career-ops'
// jd-skill-gap.mjs, coverage counted by keyword-match.mjs (synonym-aware),
// plus a boost for overlap between the job title and the resume's file name /
// opening lines (its headline). Ties within 5 points are reported as `close`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildIndex } from './resume-index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAREER_OPS = process.env.CAREER_OPS_CODE_ROOT || path.resolve(HERE, '..', 'career-ops');
const { extractJdSkills } = await import(pathToFileURL(path.join(CAREER_OPS, 'jd-skill-gap.mjs')).href);
const { analyzeCoverage, normalizeText } = await import(pathToFileURL(path.join(CAREER_OPS, 'keyword-match.mjs')).href);

// The candidate's own name is on every resume, so it says nothing about the job.
// Read from the candidate's profile at run time (config/profile.yml → candidate.full_name).
function ownNameWords() {
  try {
    const root = process.env.CAREER_OPS_ROOT || CAREER_OPS;
    const m = readFileSync(path.join(root, 'config', 'profile.yml'), 'utf8').match(/^\s*full_name:\s*["']?([^"'\n#]+)/m);
    return m ? m[1].toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1) : [];
  } catch {
    return [];
  }
}

const STOP = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'for', 'to', 'in', 'with', 'senior', 'sr', 'junior', 'jr', 'ii', 'iii', 'i', 'lead', 'resume', 'cv', 'copy', ...ownNameWords()]);

function titleTokens(s) {
  return normalizeText(String(s || ''))
    .replace(/[_\-.,/()|]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t));
}

// Capitalized words jd-skill-gap.mjs picks up that are not skills.
const NOT_SKILLS = new Set(['science', 'business', 'analytics', 'data', 'advanced', 'highly', 'qualified', 'will', 'also',
  'possess', 'qualifications', 'microsoft', 'power', 'query', 'fp', 'strong', 'experience', 'required', 'preferred',
  'bachelor', 'master', 'degree', 'ability', 'knowledge', 'skills', 'excellent', 'proven', 'must', 'plus', 'we', 'you',
  'our', 'the', 'this', 'that', 'job', 'role', 'team', 'company', 'benefits', 'responsibilities', 'requirements',
  'about', 'who', 'what', 'why', 'how', 'equal', 'opportunity', 'employer', 'united', 'states', 'remote', 'hybrid',
  'engineering', 'computer', 'management', 'mathematics', 'statistics degree', 'finance', 'economics', 'technology', 'information',
  'operations', 'research', 'development', 'design', 'systems', 'communication', 'leadership', 'innovation', 'quantitative',
  'technical', 'solutions', 'product', 'products', 'customer', 'customers', 'insights', 'reporting', 'stakeholders', 'teamwork',
  'problem solving', 'analytical', 'detail', 'office', 'english', 'travel', 'senior', 'junior', 'associate', 'manager', 'lead', 'undergraduate', 'graduate', 'phd', 'mba',
  // generic verbs / nouns that are not skills
  'using', 'use', 'used', 'preparing', 'prepare', 'prepares', 'education', 'industry', 'premium', 'property', 'casualty',
  'insurance', 'sales', 'workday', 'greenhouse', 'lever', 'ashby', 'apply', 'position', 'positions', 'candidate', 'candidates',
  'employees', 'employee', 'work', 'working', 'time', 'full', 'part', 'salary', 'pay', 'compensation', 'location',
  'monday', 'friday', 'schedule', 'shift', 'summary', 'duties', 'responsible', 'support', 'ensure', 'provide', 'including',
  'various', 'other', 'related', 'equivalent', 'preferred qualifications', 'minimum', 'years', 'year', 'level', 'new', 'york']);

export function cleanSkills(skills) {
  return [...new Set(skills.filter((s) => !NOT_SKILLS.has(normalizeText(s))))];
}

const WORD_STOP = new Set([...STOP, 'is', 'are', 'be', 'as', 'on', 'at', 'by', 'from', 'this', 'that', 'will', 'you',
  'your', 'our', 'we', 'their', 'have', 'has', 'all', 'other', 'such', 'including', 'within', 'across', 'into',
  'ability', 'experience', 'work', 'working', 'strong', 'skills', 'support', 'years', 'team', 'teams']);

function termVector(text) {
  const words = normalizeText(text).replace(/[^a-z0-9+#& ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !WORD_STOP.has(w));
  const v = new Map();
  const add = (t) => v.set(t, (v.get(t) || 0) + 1);
  for (let i = 0; i < words.length; i++) {
    add(words[i]);
    if (i + 1 < words.length) add(`${words[i]} ${words[i + 1]}`);
  }
  return v;
}

/** Cosine similarity of the JD against one resume, terms weighted by inverse
 *  frequency across the resume set so shared boilerplate counts for little. */
function cosine(jdVec, resVec, docFreq, nDocs) {
  let dot = 0, a = 0, b = 0;
  const w = (t) => Math.log(1 + nDocs / (1 + (docFreq.get(t) || 0))) + 0.1;
  for (const [t, c] of jdVec) {
    const wt = w(t);
    a += (c * wt) ** 2;
    const r = resVec.get(t);
    if (r) dot += c * wt * r * wt;
  }
  for (const [t, c] of resVec) b += (c * w(t)) ** 2;
  return a && b ? dot / Math.sqrt(a * b) : 0;
}

/** Guess the job title from the first lines of the JD when none is given. */
function guessTitle(jd) {
  const m = jd.match(/^\s*title:\s*(.+)$/im);
  if (m) return m[1].trim();
  return jd.split('\n').map((l) => l.trim()).find((l) => l.length > 3 && l.length < 90) || '';
}

/**
 * Rank resumes for one JD.
 * @returns {{ title: string, skills: string[], ranked: Array<{name, file, score, coveragePct, titleHits, present, missing}>, best, close: boolean }}
 */
export function pickResume(jdText, { title } = {}) {
  const built = buildIndex();
  const idx = { resumes: built.byStem, errors: built.errors };
  const names = Object.keys(idx.resumes);
  if (names.length === 0) throw new Error('no readable resumes in the resumes folder');
  const jobTitle = title || guessTitle(jdText);
  const skills = cleanSkills(extractJdSkills(jdText));
  const jt = new Set(titleTokens(jobTitle));
  const jdVec = termVector(jdText);
  const vecs = Object.fromEntries(names.map((n) => [n, termVector(idx.resumes[n].text)]));
  const docFreq = new Map();
  for (const n of names) for (const t of vecs[n].keys()) docFreq.set(t, (docFreq.get(t) || 0) + 1);

  const rows = names.map((name) => {
    const r = idx.resumes[name];
    const cov = analyzeCoverage(skills, r.text);
    const headline = r.text.split('\n').slice(0, 6).join(' ');
    const resumeTitle = new Set([...titleTokens(path.parse(name).name), ...titleTokens(headline)]);
    const titleHits = [...jt].filter((t) => resumeTitle.has(t));
    const titleScore = jt.size ? (titleHits.length / jt.size) * 100 : 0;
    const sim = cosine(jdVec, vecs[name], docFreq, names.length);
    return { name, file: r.upload, coveragePct: cov.coveragePct, titleHits, titleScore, sim, present: cov.present, missing: cov.missing };
  });
  // Similarity is relative: scale so the best resume's similarity reads 100.
  const maxSim = Math.max(...rows.map((r) => r.sim)) || 1;
  const ranked = rows.map((r) => {
    const simPct = Math.round((r.sim / maxSim) * 100);
    // 40% whole-text similarity, 40% skill coverage, 20% title alignment.
    const score = Math.round(simPct * 0.4 + r.coveragePct * 0.4 + r.titleScore * 0.2);
    const { titleScore, sim, ...rest } = r;
    return { ...rest, simPct, score };
  }).sort((a, b) => b.score - a.score || b.coveragePct - a.coveragePct);

  const best = ranked[0];
  const close = ranked.length > 1 && best.score - ranked[1].score < 5;
  return { title: jobTitle, skills, ranked, best, close, errors: idx.errors };
}

export function reason(best) {
  const matched = best.present.slice(0, 5).join(', ') || 'no listed skills';
  const t = best.titleHits.length ? `; title words: ${best.titleHits.join(', ')}` : '';
  return `${best.name}: matched ${matched}${t}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const jdFile = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--title');
  const ti = args.indexOf('--title');
  if (!jdFile) {
    console.error('usage: node autoapply/pick-resume.mjs <jd-file> [--title "Job Title"] [--json]');
    process.exit(2);
  }
  const res = pickResume(readFileSync(jdFile, 'utf8'), { title: ti >= 0 ? args[ti + 1] : undefined });
  if (args.includes('--json')) {
    console.log(JSON.stringify({ ...res, ranked: res.ranked.map(({ present, missing, ...r }) => ({ ...r, present: present.length, missing: missing.length })) }, null, 1));
  } else {
    console.log(`Job: ${res.title}  (${res.skills.length} skills extracted)`);
    for (const r of res.ranked) console.log(`  ${String(r.score).padStart(3)}  ${r.name}  (similarity ${r.simPct}, skills ${r.coveragePct}%, title ${r.titleHits.join(',') || '-'})`);
    console.log(`\nPick: ${reason(res.best)}${res.close ? '  [close call]' : ''}`);
    for (const e of res.errors) console.log(`  skipped ${e.file}: ${e.error}`);
  }
}
