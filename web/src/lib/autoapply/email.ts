/**
 * email.ts: read the candidate's mailbox for verification codes (local fork
 * addition). IMAP over TLS with an app password; the password is kept in the
 * macOS Keychain (service "career-ops-autoapply-imap"), never in a file. The
 * address and server are in data/autoapply/email.json. Read-only: messages
 * are searched and read, never sent, moved or deleted.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";
import { extractCode, extractVerifyLink, extractLinkMatching, htmlToText, mailFitsCompany } from "./email-code.mjs";
import { findVerificationInBrowser, mailBrowserReady } from "./mail-browser";

const SERVICE = "career-ops-autoapply-imap";
type EmailConfig = { email: string; host: string; port: number };

const cfgFile = () => path.join(autoapplyDir(careerOpsRoot()), "email.json");

export function readEmailConfig(): EmailConfig | null {
  try {
    const c = JSON.parse(fs.readFileSync(cfgFile(), "utf8"));
    return c?.email ? c : null;
  } catch {
    return null;
  }
}

function keychainGet(account: string): string | null {
  try {
    return execFileSync("security", ["find-generic-password", "-a", account, "-s", SERVICE, "-w"], { encoding: "utf8", windowsHide: true }).trim();
  } catch {
    return null;
  }
}
function keychainSet(account: string, password: string) {
  execFileSync("security", ["add-generic-password", "-U", "-a", account, "-s", SERVICE, "-w", password], { windowsHide: true });
}
function keychainDelete(account: string) {
  try {
    execFileSync("security", ["delete-generic-password", "-a", account, "-s", SERVICE], { windowsHide: true });
  } catch {
    /* not stored */
  }
}

/** Default IMAP server for common providers. */
export function imapHostFor(email: string): string {
  const d = email.split("@")[1]?.toLowerCase() || "";
  if (/gmail\.com|googlemail\.com/.test(d)) return "imap.gmail.com";
  if (/outlook|hotmail|live\.com|msn\.com/.test(d)) return "outlook.office365.com";
  if (/yahoo/.test(d)) return "imap.mail.yahoo.com";
  if (/icloud|me\.com|mac\.com/.test(d)) return "imap.mail.me.com";
  return `imap.${d}`;
}

function client(cfg: EmailConfig, password: string) {
  return new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.email, pass: password }, logger: false });
}

export function emailStatus() {
  const cfg = readEmailConfig();
  return cfg ? { connected: !!keychainGet(cfg.email), email: cfg.email, host: cfg.host } : { connected: false, email: "", host: "" };
}

/** Test the login, then remember it. Throws with the server's reason on failure. */
export async function connectEmail(email: string, password: string, host?: string, port = 993) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That doesn't look like an email address.");
  const cfg: EmailConfig = { email: email.trim(), host: (host || imapHostFor(email)).trim(), port };
  const c = client(cfg, password);
  try {
    await c.connect();
    await c.mailboxOpen("INBOX", { readOnly: true });
  } catch (e) {
    throw new Error(`Login failed at ${cfg.host}: ${(e as Error).message}. Gmail needs an app password (Google Account → Security → App passwords) and IMAP turned on.`);
  } finally {
    await c.logout().catch(() => {});
  }
  keychainSet(cfg.email, password);
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 1));
  return emailStatus();
}

export function disconnectEmail() {
  const cfg = readEmailConfig();
  if (cfg) keychainDelete(cfg.email);
  try {
    fs.unlinkSync(cfgFile());
  } catch {
    /* already gone */
  }
}

export type FoundMail = { code: string | null; link: string | null; from: string; subject: string; date: string };

/** Newest message since `sinceMs` (optionally mentioning `hint`, e.g. the company) carrying a code or a verify link. */
export async function findVerification(sinceMs: number, hint?: string, linkPattern?: RegExp): Promise<FoundMail | null> {
  const cfg = readEmailConfig();
  const pw = cfg && keychainGet(cfg.email);
  if (!cfg || !pw) return null;
  const c = client(cfg, pw);
  try {
    await c.connect();
    const boxes = ["INBOX"];
    // Gmail files some of these under Spam/Promotions; All Mail covers both.
    if (cfg.host === "imap.gmail.com") boxes.push("[Gmail]/All Mail", "[Gmail]/Spam");
    // A mail that names this company wins; one that names no company is a
    // fallback; one addressed to ANOTHER company is never used (its code would
    // be wrong for this form).
    let fallback: FoundMail | null = null;
    for (const box of boxes) {
      const lock = await c.getMailboxLock(box).catch(() => null);
      if (!lock) continue;
      try {
        const uids = (await c.search({ since: new Date(sinceMs - 86_400_000) }, { uid: true })) || [];
        const recent = uids.slice(-40).reverse();
        for (const uid of recent) {
          const msg = await c.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const when = msg.internalDate ? new Date(msg.internalDate).getTime() : 0;
          if (when && when < sinceMs - 60_000) continue;
          const mail = await simpleParser(msg.source);
          const html = typeof mail.html === "string" ? mail.html : "";
          // Some senders (Greenhouse security codes) send HTML only: read the code from that.
          const text = mail.text?.trim() ? mail.text : htmlToText(html);
          const subject = mail.subject || "";
          const from = mail.from?.text || "";
          const fit = hint ? mailFitsCompany(hint, from, subject, text) : "unknown";
          if (fit === "other") continue;
          if (fit === "unknown" && hint && !/greenhouse|workday|lever|ashby|icims|smartrecruiters|paylocity|verif|security code|one[- ]time|passcode/i.test(`${from} ${subject}`)) continue;
          let found: FoundMail | null = null;
          if (linkPattern) {
            const want = extractLinkMatching(html, text, linkPattern);
            if (want) found = { code: null, link: want, from, subject, date: new Date(when || Date.now()).toISOString() };
          } else {
            const code = extractCode(subject, text);
            const link = extractVerifyLink(html, text);
            if (code || link) found = { code, link, from, subject, date: new Date(when || Date.now()).toISOString() };
          }
          if (!found) continue;
          if (fit === "match") return found;
          fallback ??= found;
        }
      } finally {
        lock.release();
      }
    }
    return fallback;
  } finally {
    await c.logout().catch(() => {});
  }
}

/** Poll the mailbox for a link matching `pattern` (account activation, password reset) sent after `sinceMs`. */
export async function waitForLink(sinceMs: number, hint: string, pattern: RegExp, timeoutMs = 240_000): Promise<string | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const f = await findVerification(sinceMs, hint, pattern);
      if (f?.link) return f.link;
    } catch {
      /* transient IMAP error */
    }
    try {
      const f = await findVerificationInBrowser(sinceMs, hint, pattern);
      if (f?.link) return f.link;
    } catch {
      /* signed out / page changed */
    }
    await new Promise((r) => setTimeout(r, 12_000));
  }
  return null;
}

/** A mailbox codes can be read from: IMAP app password, or Gmail signed in on the Email tab. */
export function codeMailboxReady(): boolean {
  return emailStatus().connected || mailBrowserReady();
}

/** Poll the mailbox for a code that arrived after `sinceMs`. */
export async function waitForCode(sinceMs: number, hint: string, timeoutMs = 180_000): Promise<string | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const f = await findVerification(sinceMs, hint);
      if (f?.code) return f.code;
    } catch {
      /* transient IMAP error: try again */
    }
    // No IMAP app password: read the mailbox signed in on the Email tab.
    try {
      const f = await findVerificationInBrowser(sinceMs, hint);
      if (f?.code) return f.code;
    } catch {
      /* page changed / signed out: try again */
    }
    await new Promise((r) => setTimeout(r, 12_000));
  }
  return null;
}

export type AlertMail = { id: string; date: string; subject: string; text: string; html: string };

/**
 * LinkedIn job-alert emails received after `sinceMs` (read-only). Used by the
 * LinkedIn tab to import jobs without ever signing in to LinkedIn.
 */
export async function linkedInAlertEmails(sinceMs: number, max = 40): Promise<AlertMail[]> {
  const cfg = readEmailConfig();
  const pw = cfg && keychainGet(cfg.email);
  if (!cfg || !pw) return [];
  const c = client(cfg, pw);
  const out: AlertMail[] = [];
  const seen = new Set<string>();
  try {
    await c.connect();
    const boxes = cfg.host === "imap.gmail.com" ? ["[Gmail]/All Mail", "INBOX"] : ["INBOX"];
    for (const box of boxes) {
      const lock = await c.getMailboxLock(box).catch(() => null);
      if (!lock) continue;
      try {
        const uids = (await c.search({ since: new Date(sinceMs - 86_400_000), from: "linkedin.com" }, { uid: true })) || [];
        for (const uid of uids.slice(-max).reverse()) {
          const msg = await c.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const when = msg.internalDate ? new Date(msg.internalDate).getTime() : 0;
          if (when && when < sinceMs) continue;
          const mail = await simpleParser(msg.source);
          const subject = mail.subject || "";
          const from = mail.from?.text || "";
          if (!/jobalerts|jobs-noreply|job alert|jobs? (for|matching)|new jobs|is hiring|recommended jobs|apply now/i.test(`${from} ${subject}`)) continue;
          const id = mail.messageId || `${box}:${uid}`;
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ id, date: new Date(when || Date.now()).toISOString(), subject, text: mail.text || "", html: typeof mail.html === "string" ? mail.html : "" });
        }
      } finally {
        lock.release();
      }
    }
    return out;
  } finally {
    await c.logout().catch(() => {});
  }
}
