/**
 * email-code.mjs: pull a one-time verification code or a verification link out
 * of an email (local fork addition). Pure, so `node --test` can check it.
 */

const STOP = new Set(["application", "security", "verification", "password", "passcode", "account", "address", "candidate", "greenhouse", "workday", "confirm"]);

/** Readable text of an HTML-only email (Greenhouse sends its security code with no plain-text part). */
export function htmlToText(html) {
  return String(html || "")
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** The most likely one-time code in subject + body, or null. */
export function extractCode(subject, text) {
  const all = `${subject || ""}\n${text || ""}`;
  // "…paste this code into the security code field on your application: XXXXXXXX"
  // — the token right after the colon is the code, even when it is all letters.
  for (const m of all.matchAll(/(?:code|passcode|otp|pin)\b[^:\n]{0,90}:\s*([A-Za-z0-9]{4,12})\b/gi)) {
    const t = m[1];
    if (STOP.has(t.toLowerCase())) continue;
    if (/^\d{4,10}$/.test(t) ? !/^(19|20)\d{2}$/.test(t) : t.length >= 6 && (/\d/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t)))) return t;
  }
  const near = [];
  // A token on the same line as / right after "code", "passcode", "OTP", "PIN".
  const re = /(?:code|passcode|one[- ]time|otp|pin|verification)\b[^\n]{0,120}/gi;
  for (const m of all.matchAll(re)) {
    const window = m[0] + "\n" + all.slice(m.index + m[0].length, m.index + m[0].length + 120);
    for (const t of window.match(/\b[A-Za-z0-9]{4,12}\b/g) || []) near.push(t);
  }
  const good = (t) => {
    if (STOP.has(t.toLowerCase())) return false;
    if (/^\d{4,10}$/.test(t)) return !/^(19|20)\d{2}$/.test(t); // digits, but not a year
    return t.length >= 6 && /\d/.test(t) && /[A-Za-z]/.test(t); // mixed letters+digits
  };
  return near.find(good) ?? null;
}

const squash = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const GENERIC = new Set(["jobs", "careers", "career", "inc", "llc", "corp", "corporation", "company", "group", "holdings", "the", "and", "default", "jobsat", "team"]);

/**
 * Is this email for `company`? "match" (it names the company), "other" (its
 * subject names a different company: "…your application to Acme"), or
 * "unknown" (no company in it). `company` may be a display name ("Pacific
 * Fusion") or a board slug ("vectranetworks", "jobsatphamily").
 */
export function mailFitsCompany(company, from, subject, text) {
  const h = squash(company);
  if (h.length < 3) return "unknown";
  const hay = squash(`${from} ${subject} ${String(text || "").slice(0, 3000)}`);
  if (hay.includes(h)) return "match";
  const words = String(company).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC.has(w));
  if (words.length && words.every((w) => hay.includes(w))) return "match";
  const named = String(subject || "").match(/(?:application|apply(?:ing)?|interest)\s+(?:to|at|for|with)\s+(.+?)\s*[!.]*$/i)?.[1];
  if (!named) return "unknown";
  // The subject names a company: this one, if its first real word is in the hint
  // (slug "vectranetworks" ← "Vectra"), otherwise someone else.
  const first = named.toLowerCase().split(/[^a-z0-9]+/).find((w) => w.length >= 3 && !GENERIC.has(w));
  if (first && (h.includes(first) || squash(named).includes(h))) return "match";
  return "other";
}

/** A link that verifies an email / activates an account, or null. */
export function extractVerifyLink(html, text) {
  const hrefs = [...String(html || "").matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((m) => m[1]);
  const plain = String(text || "").match(/https?:\/\/\S+/g) || [];
  const all = [...hrefs, ...plain].map((u) => u.replace(/&amp;/g, "&").replace(/[).,>]+$/, ""));
  return all.find((u) => /verif|confirm|activat|validate|token=/i.test(u) && !/unsubscribe|privacy|preferences/i.test(u)) ?? null;
}

/** All links in an email (href + plain text), cleaned. */
function allLinks(html, text) {
  const hrefs = [...String(html || "").matchAll(/href="(https?:\/\/[^"]+)"/gi)].map((m) => m[1]);
  const plain = String(text || "").match(/https?:\/\/\S+/g) || [];
  return [...hrefs, ...plain].map((u) => u.replace(/&amp;/g, "&").replace(/[).,>]+$/, ""));
}

/** The first link matching `pattern` (e.g. a Workday activation or password-reset link), or null. */
export function extractLinkMatching(html, text, pattern) {
  return allLinks(html, text).find((u) => pattern.test(u) && !/unsubscribe|privacy|preferences/i.test(u)) ?? null;
}
