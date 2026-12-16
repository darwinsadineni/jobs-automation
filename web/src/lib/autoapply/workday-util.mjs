/**
 * workday-util.mjs: pure helpers for the Workday applier (local fork addition).
 * Plain .mjs so `node --test` can import them.
 */
import crypto from "node:crypto";

/** "https://acme.wd1.myworkdayjobs.com/en-US/careers/job/…" → "acme.wd1.myworkdayjobs.com" (one account per tenant host). */
export function workdayHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isWorkdayUrl(url) {
  return /(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$|(^|\.)myworkday\.com$/.test(workdayHost(url));
}

/**
 * A strong random password that meets Workday's usual rules: 16 characters
 * with upper, lower, digit and special characters, no ambiguous characters.
 */
export function generatePassword(length = 16) {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@#$%^&*"];
  const all = sets.join("");
  const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
  while (chars.length < length) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** Activation / verification link in a Workday email for this tenant. */
export function verifyLinkPattern(host) {
  const base = String(host || "").split(".")[0].replace(/[^a-z0-9-]/gi, "");
  return new RegExp(`(${base}[^/]*\\.myworkday(jobs|site)?\\.com|myworkday(jobs|site)?\\.com)[^\\s"]*(activat|verif|confirm|validat)`, "i");
}

/** Password-reset link in a Workday email for this tenant. */
export function resetLinkPattern(host) {
  const base = String(host || "").split(".")[0].replace(/[^a-z0-9-]/gi, "");
  return new RegExp(`(${base}[^/]*\\.myworkday(jobs|site)?\\.com|myworkday(jobs|site)?\\.com)[^\\s"]*(reset|password|forgot)`, "i");
}

/** "Select One" / "Select…" placeholders mean nothing is chosen yet. */
export function isPlaceholder(v) {
  return !String(v || "").trim() || /^(select one|select\b|choose\b|--|please select)/i.test(String(v).trim());
}

/** Today as MM/DD/YYYY (Workday self-identification dates). */
export function todayMDY(d = new Date()) {
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
}
