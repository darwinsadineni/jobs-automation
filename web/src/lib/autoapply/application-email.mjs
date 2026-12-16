/**
 * application-email.mjs: which email address goes on applications (local fork
 * addition). The resume files keep the email printed on them (profile.yml →
 * candidate.email); forms, cover letters and verification codes use this one.
 *
 * Order: the address set on the Email tab → the mailbox signed in on the Email
 * tab → the mailbox connected with an app password (IMAP) → profile.yml.
 * Plain .mjs so `node --test` can import it.
 */
import fs from "node:fs";
import path from "node:path";

const dir = (root) => path.join(root, "data", "autoapply");
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const valid = (e) => typeof e === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim());

/** @returns {{ email: string, source: "set" | "mailbox" | "imap" | "profile" | "none" }} */
export function applicationEmail(root, profileEmail = "") {
  const set = readJson(path.join(dir(root), "application-email.json"))?.email;
  if (valid(set)) return { email: set.trim(), source: "set" };
  const mailbox = readJson(path.join(dir(root), "mail-browser.json"))?.email;
  if (valid(mailbox)) return { email: mailbox.trim(), source: "mailbox" };
  const imap = readJson(path.join(dir(root), "email.json"))?.email;
  if (valid(imap)) return { email: imap.trim(), source: "imap" };
  return valid(profileEmail) ? { email: profileEmail.trim(), source: "profile" } : { email: "", source: "none" };
}

/** Set (or clear with null/"") the address used on applications. */
export function writeApplicationEmail(root, email) {
  const f = path.join(dir(root), "application-email.json");
  if (!email) {
    fs.rmSync(f, { force: true });
    return;
  }
  if (!valid(email)) throw new Error("That doesn't look like an email address.");
  fs.mkdirSync(dir(root), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ email: email.trim(), setAt: new Date().toISOString() }, null, 1));
}

/** One line for the AI prompts, so it never copies the resume's email into a form. */
export function applicationEmailNote(email, resumeEmail) {
  if (!email) return "";
  const differs = resumeEmail && resumeEmail.toLowerCase() !== email.toLowerCase();
  return `\nEMAIL FOR THIS APPLICATION: ${email}. Use it in every email / confirm-email field${differs ? ` (NOT ${resumeEmail}, which is only the email printed on the resume)` : ""}.`;
}
