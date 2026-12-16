/**
 * known-jobs.mjs: keep scan results to NEW postings inside the chosen window
 * (local fork addition).
 *
 * "Already have it" = the posting is in the pipeline inbox, the tracker, the
 * auto-apply queue, or was added by an earlier scan (scan-history status
 * "added"). Matched by normalized URL, and by company + title so the same
 * opening re-listed under a new URL is caught too.
 *
 * "Inside the window" = a posting date on or after the cutoff day. Scanner
 * dates are whole days (YYYY-MM-DD), so "24h" keeps today and yesterday (UTC);
 * a posting with no date is dropped, since nothing proves it is recent.
 *
 * Plain .mjs so `node --test` can import it. The URL normalizer is injected
 * (the root url-key.mjs in production) so there is one rule for URL identity.
 */

const words = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** company + title identity, e.g. "acme inc|senior data analyst". */
export function companyTitleKey(company, title) {
  const c = words(company).replace(/\b(inc|llc|ltd|corp|corporation|co|company|group|the)\b/g, "").replace(/\s+/g, " ").trim();
  const t = words(title);
  return c && t ? `${c}|${t}` : "";
}

/** Rows of `- [ ] url | company | title | ...` in data/pipeline.md (checked or not). */
export function parsePipelineEntries(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^\s*-\s*\[[ xX!]\]\s*(\S+)(?:\s*\|\s*([^|]*))?(?:\s*\|\s*([^|]*))?/.exec(line);
    if (m && /^https?:\/\//.test(m[1])) out.push({ url: m[1], company: (m[2] || "").trim(), title: (m[3] || "").trim() });
  }
  return out;
}

/** Tracker rows: every URL in the table, plus company + role columns. */
export function parseTrackerEntries(text) {
  const lines = String(text ?? "").split("\n").filter((l) => l.trim().startsWith("|"));
  if (lines.length < 2) return [];
  const head = lines[0].split("|").map((c) => c.trim().toLowerCase());
  const ci = head.indexOf("company");
  const ri = head.indexOf("role");
  const out = [];
  for (const l of lines.slice(2)) {
    const cells = l.split("|").map((c) => c.trim());
    const url = (l.match(/https?:\/\/[^\s)|\]]+/) || [])[0] || "";
    out.push({ url, company: ci >= 0 ? cells[ci] || "" : "", title: ri >= 0 ? cells[ri] || "" : "" });
  }
  return out;
}

/** scan-history.tsv rows the scanner ADDED (shown to the candidate before). */
export function parseHistoryAdded(text) {
  const lines = String(text ?? "").split("\n");
  const head = (lines[0] || "").split("\t");
  const ui = head.indexOf("url");
  const si = head.indexOf("status");
  const ti = head.indexOf("title");
  const ci = head.indexOf("company");
  if (ui < 0 || si < 0) return [];
  const out = [];
  for (const l of lines.slice(1)) {
    const c = l.split("\t");
    if (c[si] === "added" && c[ui]) out.push({ url: c[ui], company: ci >= 0 ? c[ci] : "", title: ti >= 0 ? c[ti] : "" });
  }
  return out;
}

/**
 * @param {{url:string,company?:string,title?:string}[][]} sources
 * @param {(u:string)=>string} normalize
 */
export function buildKnown(sources, normalize) {
  const urls = new Set();
  const keys = new Set();
  for (const list of sources) {
    for (const e of list || []) {
      const n = e.url ? safe(normalize, e.url) : "";
      if (n) urls.add(n);
      const k = companyTitleKey(e.company, e.title);
      if (k) keys.add(k);
    }
  }
  return { urls, keys };
}

const safe = (fn, v) => {
  try {
    return fn(v) || "";
  } catch {
    return "";
  }
};

/** YYYY-MM-DD of a posting date (ISO day string or epoch ms); "" when unknown. */
export function postedDay(v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

/** First day (UTC) inside a "posted within N days" window. */
export function cutoffDay(sinceDays, now = Date.now()) {
  const d = Math.max(1, Math.round(Number(sinceDays) || 1));
  return new Date(now - d * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Why an offer should be hidden: "known" | "stale" | "undated" | null (keep).
 * @param {{url:string,company:string,title:string,postedAt?:string|number}} offer
 */
export function hideReason(offer, known, { sinceDays, now = Date.now(), normalize }) {
  const n = safe(normalize, offer.url);
  if ((n && known.urls.has(n)) || known.keys.has(companyTitleKey(offer.company, offer.title))) return "known";
  if (sinceDays > 0) {
    const day = postedDay(offer.postedAt);
    if (!day) return "undated";
    if (day < cutoffDay(sinceDays, now)) return "stale";
  }
  return null;
}

/** URLs already taken into auto-apply (data/autoapply/queue.json), any status. */
export function autoapplyUrls(queueJson) {
  try {
    const q = JSON.parse(queueJson || "[]");
    const list = Array.isArray(q) ? q : q.jobs || [];
    return new Set(list.map((j) => String(j.url || "").trim().replace(/\/+$/, "")).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Inbox rows minus those already in auto-apply. */
export function withoutAutoapplied(jobs, urls) {
  return jobs.filter((j) => !urls.has(String(j.url || "").trim().replace(/\/+$/, "")));
}
