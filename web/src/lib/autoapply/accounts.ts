/**
 * accounts.ts: candidate accounts that career sites ask for before the
 * application form (local fork addition).
 *
 * When an application opens on a sign-in / create-account page, auto-apply
 * creates an account with the application email and a strong random password,
 * verifies it from the email (code or link) and continues to the form. Next
 * time the same site asks, it signs in with the saved password.
 *
 * Passwords live ONLY in the macOS Keychain (service "career-ops-accounts",
 * account "<site>|<email>"); data/autoapply/accounts.json holds the list
 * without passwords. Workday accounts (workday.ts, service "career-ops-workday")
 * are listed alongside. The Accounts tab shows them; a password is read from
 * the Keychain only when the candidate presses Show / Copy.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";
import { readIdentity } from "./profile-answers.mjs";
import { generatePassword } from "./workday-util.mjs";
import { CREATE_LINK, FORGOT_LINK, SIGNIN_BUTTON, SIGNUP_BUTTON, authKind, inputRole, siteOf } from "./accounts-util.mjs";
import { codeMailboxReady, waitForCode, waitForLink } from "./email";
import { liveStep } from "./live";

const SERVICE = "career-ops-accounts";
const WORKDAY_SERVICE = "career-ops-workday";

export type AccountRow = {
  source: "site" | "workday";
  site: string;
  email: string;
  company?: string;
  url?: string;
  createdAt: string;
  lastUsedAt?: string;
  verified?: boolean;
  note?: string;
};
type Index = Record<string, Omit<AccountRow, "source">>;

const indexFile = () => path.join(autoapplyDir(careerOpsRoot()), "accounts.json");
function readIndex(): Index {
  try {
    return JSON.parse(fs.readFileSync(indexFile(), "utf8"));
  } catch {
    return {};
  }
}
function noteAccount(site: string, email: string, patch: Partial<AccountRow> = {}) {
  const all = readIndex();
  const key = `${site}|${email.toLowerCase()}`;
  all[key] = { ...(all[key] ?? { site, email, createdAt: new Date().toISOString() }), site, email, ...patch };
  fs.mkdirSync(path.dirname(indexFile()), { recursive: true });
  fs.writeFileSync(indexFile(), JSON.stringify(all, null, 1));
}

const keyOf = (site: string, email: string) => `${site}|${email.toLowerCase()}`;
function keychainGet(service: string, account: string): string | null {
  try {
    return execFileSync("security", ["find-generic-password", "-a", account, "-s", service, "-w"], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}
function keychainSet(account: string, pw: string) {
  execFileSync("security", ["add-generic-password", "-U", "-a", account, "-s", SERVICE, "-w", pw], { windowsHide: true });
}

/** Every saved account, newest first (no passwords). */
export function listAccounts(): AccountRow[] {
  const rows: AccountRow[] = Object.values(readIndex()).map((a) => ({ ...a, source: "site" as const }));
  try {
    const wd = JSON.parse(fs.readFileSync(path.join(autoapplyDir(careerOpsRoot()), "workday-accounts.json"), "utf8")) as Record<string, { email: string; createdAt: string; verified?: boolean }>;
    for (const [host, a] of Object.entries(wd)) rows.push({ source: "workday", site: host, email: a.email, createdAt: a.createdAt, verified: a.verified, url: `https://${host}` });
  } catch {
    /* no Workday accounts yet */
  }
  return rows.sort((a, b) => String(b.lastUsedAt || b.createdAt).localeCompare(String(a.lastUsedAt || a.createdAt)));
}

/** One account's password, read from the Keychain (only when the candidate asks). */
export function revealPassword(source: string, site: string, email: string): string | null {
  return keychainGet(source === "workday" ? WORKDAY_SERVICE : SERVICE, keyOf(site, email));
}

/**
 * The password for this site's account, for the orchestrator to type itself
 * (Claude never sees it). `create`: use the saved one, or make a strong one and
 * save it to the Keychain FIRST. Without `create`: only a saved one.
 */
export function accountPassword(site: string, email: string, o: { create: boolean; company?: string; url?: string }): { password: string; created: boolean } | null {
  const saved = keychainGet(SERVICE, keyOf(site, email));
  if (saved) return { password: saved, created: false };
  if (!o.create) return null;
  const pw = generatePassword(16);
  keychainSet(keyOf(site, email), pw);
  noteAccount(site, email, { company: o.company, url: o.url, verified: false, note: "created by auto-apply" });
  return { password: pw, created: true };
}

/** An account was used successfully: stamp it, and mark it verified. */
export function touchAccount(site: string, email: string, company?: string) {
  if (!keychainGet(SERVICE, keyOf(site, email))) return;
  noteAccount(site, email, { lastUsedAt: new Date().toISOString(), verified: true, ...(company ? { company } : {}) });
}

/** Save an account the candidate made themselves (site URL or host, email, password). */
export function addAccount(siteOrUrl: string, email: string, password: string, note = "") {
  const raw = String(siteOrUrl || "").trim();
  const site = siteOf(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!site || !/\./.test(site)) throw new Error("Enter the site, e.g. careers.example.com or its URL.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || "").trim())) throw new Error("That doesn't look like an email address.");
  if (!password) throw new Error("Enter the password.");
  keychainSet(keyOf(site, email.trim()), password);
  noteAccount(site, email.trim(), { note: note || "added by you", verified: true });
  return { site };
}

/** Forget a site account: its Keychain password and its row. (Workday accounts are kept: workday.ts signs in with them.) */
export function deleteAccount(site: string, email: string) {
  try {
    execFileSync("security", ["delete-generic-password", "-a", keyOf(site, email), "-s", SERVICE], { windowsHide: true, stdio: "ignore" });
  } catch {
    /* already gone */
  }
  const all = readIndex();
  delete all[keyOf(site, email)];
  fs.writeFileSync(indexFile(), JSON.stringify(all, null, 1));
}

// ── page helpers ────────────────────────────────────────────────────────────
type Snap = { frame: Frame; passwords: number; emails: number; otherInputs: number; text: string; buttons: string[] };

/** The frame showing an account form (password / email-first), with what is on it. */
async function snapshot(page: Page): Promise<Snap | null> {
  let best: Snap | null = null;
  for (const frame of page.frames()) {
    const s = await frame
      .evaluate(() => {
        const vis = (el: Element) => {
          const r = (el as HTMLElement).getBoundingClientRect();
          const st = getComputedStyle(el as HTMLElement);
          return r.width > 2 && r.height > 2 && st.visibility !== "hidden" && st.display !== "none";
        };
        const inputs = Array.from(document.querySelectorAll("input")).filter((i) => vis(i) && !["hidden", "submit", "button", "checkbox", "radio", "file", "image", "reset", "search"].includes(i.type));
        const passwords = inputs.filter((i) => i.type === "password").length;
        const emails = inputs.filter((i) => i.type === "email" || /e-?mail|user ?name|login/i.test(`${i.name} ${i.id} ${i.getAttribute("aria-label") || ""} ${i.placeholder}`)).length;
        const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], [role="button"], a'))
          .filter(vis)
          .map((b) => ((b as HTMLElement).innerText || (b as HTMLInputElement).value || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim())
          .filter((t) => t && t.length < 60);
        return { passwords, emails, otherInputs: inputs.length - passwords - emails, text: (document.body?.innerText || "").slice(0, 4000), buttons };
      })
      .catch(() => null);
    if (!s) continue;
    if (!best || s.passwords > best.passwords || (s.passwords === best.passwords && s.emails > best.emails)) best = { frame, ...s };
  }
  return best;
}

/** A visible page with a password box (an account wall). */
export async function hasPasswordInput(page: Page): Promise<boolean> {
  const s = await snapshot(page);
  return !!s && s.passwords > 0;
}

type Inp = { n: number; type: string; label: string; required: boolean; checked: boolean };
async function readInputs(frame: Frame): Promise<Inp[]> {
  return frame
    .evaluate(() => {
      const vis = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el as HTMLElement).visibility !== "hidden";
      };
      const labelOf = (i: HTMLInputElement) => {
        const byFor = i.id ? document.querySelector(`label[for="${CSS.escape(i.id)}"]`)?.textContent : "";
        const wrap = i.closest("label")?.textContent;
        const lb = i.getAttribute("aria-labelledby");
        const byAria = lb ? lb.split(/\s+/).map((x) => document.getElementById(x)?.textContent || "").join(" ") : "";
        return [i.getAttribute("aria-label"), byFor, wrap, byAria, i.placeholder, i.name, i.id].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
      };
      const out: { n: number; type: string; label: string; required: boolean; checked: boolean }[] = [];
      let n = 0;
      for (const i of Array.from(document.querySelectorAll("input"))) {
        if (["hidden", "submit", "button", "image", "reset", "file", "search", "radio"].includes(i.type)) continue;
        // Checkboxes are often styled away; keep them if their label shows.
        if (i.type !== "checkbox" && !vis(i)) continue;
        i.setAttribute("data-co-acct", String(n));
        out.push({ n, type: i.type, label: labelOf(i), required: i.required || i.getAttribute("aria-required") === "true", checked: i.checked });
        n++;
      }
      return out;
    })
    .catch(() => []);
}

async function clickByText(frame: Frame, re: RegExp): Promise<boolean> {
  const cands = frame.locator('button, input[type="submit"], [role="button"], a');
  const n = Math.min(await cands.count().catch(() => 0), 200);
  for (let i = 0; i < n; i++) {
    const el = cands.nth(i);
    if (!(await el.isVisible().catch(() => false)) || (await el.isDisabled().catch(() => false))) continue;
    const t = ((await el.innerText().catch(() => "")) || (await el.getAttribute("value").catch(() => "")) || (await el.getAttribute("aria-label").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (re.test(t)) {
      await el.click({ timeout: 8000 }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function settle(page: Page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2500);
}

const errorText = (t: string) => /(already (exists|registered|in use|have an account)|account (with this|for this) e-?mail)/i.test(t);
const badLogin = (t: string) => /(invalid|incorrect|wrong|not recogni[sz]ed|doesn'?t match|unable to sign in|couldn'?t sign you in|failed to (sign|log) ?in)/i.test(t);
const verifyText = (t: string) => /(verify|confirm|activate) your (e-?mail|account)|check your (e-?mail|inbox)|(verification|activation|confirmation) (link|e-?mail) (has been |was )?sent|we('ve| have) sent (you )?(an? )?(e-?mail|link)/i.test(t);
const codeText = (t: string) => /(enter|type) (the |your )?(\d+[- ]digit )?(verification|security|one[- ]time|confirmation)? ?code|code (was|has been) sent/i.test(t);

/** Fill an account form: email, password(s), name, phone, terms. */
async function fillAccountForm(frame: Frame, email: string, pw: string | null) {
  const id = readIdentity(careerOpsRoot());
  for (const inp of await readInputs(frame)) {
    const el = frame.locator(`[data-co-acct="${inp.n}"]`).first();
    const role = inputRole(inp);
    const val =
      role === "password" || role === "password2" ? pw
      : role === "email" || role === "email2" || role === "username" ? email
      : role === "first" ? id.first_name
      : role === "last" ? id.last_name
      : role === "name" ? id.full_name
      : role === "phone" && inp.required ? id.phone
      : null;
    if (role === "terms" && !inp.checked) {
      // Agreeing to the site's terms is part of creating the account.
      await el.check({ force: true, timeout: 4000 }).catch(() => el.click({ force: true, timeout: 4000 }).catch(() => {}));
      continue;
    }
    if (val) await el.fill(String(val), { timeout: 6000 }).catch(() => {});
  }
}

/** After creating an account: pass the emailed code or open the emailed link. */
async function verifyByEmail(page: Page, frame: Frame, since: number, company: string, site: string, jobUrl: string): Promise<string | null> {
  const t = await frame.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  if (!codeText(t) && !verifyText(t)) return null;
  if (!codeMailboxReady()) return "The site emailed a verification, and no mailbox is connected to read it. Connect your email on the Email login tab, then Retry; the account and its password are saved in the Accounts tab.";
  if (codeText(t)) {
    liveStep(`${company}: reading the account verification code from your email…`);
    const code = await waitForCode(since, company || site, 4 * 60_000);
    if (!code) return "No account verification code arrived in your email within 4 minutes. The account and its password are saved in the Accounts tab; Retry is safe.";
    const box = frame.locator('input[autocomplete="one-time-code"]:visible, input[name*="code" i]:visible, input[id*="code" i]:visible, input[maxlength="1"]:visible');
    if ((await frame.locator('input[maxlength="1"]:visible').count()) >= code.length) {
      const boxes = frame.locator('input[maxlength="1"]:visible');
      for (let i = 0; i < code.length; i++) await boxes.nth(i).fill(code[i]);
    } else await box.first().fill(code).catch(() => {});
    await clickByText(frame, /^(verify|confirm|continue|next|submit)( code| email| account)?$/i);
    await settle(page);
    return null;
  }
  liveStep(`${company}: opening the account verification link from your email…`);
  const base = site.split(".").slice(-2)[0].replace(/[^a-z0-9-]/gi, "");
  const link = await waitForLink(since, company || site, new RegExp(`${base}[^\\s"]*(verif|activat|confirm|validat|token|register)`, "i"), 4 * 60_000);
  if (!link) return "No account verification email arrived within 4 minutes. The account and its password are saved in the Accounts tab; Retry is safe.";
  await page.goto(link, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(3000);
  await page.goto(jobUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return null;
}

/**
 * The application opened on a sign-in / create-account page: sign in with the
 * saved password, or create the account (password saved to the Keychain
 * first), verify it from email, and leave the page past the wall.
 * Returns null when past the wall, or a message for the candidate.
 */
export async function passAccountWall(page: Page, jobUrl: string, company: string): Promise<string | null> {
  const site = siteOf(page.url()) || siteOf(jobUrl);
  const email = readIdentity(careerOpsRoot()).email;
  if (!email) return "This site needs an account, and no application email is set. Set it on the Email login tab, then Retry.";
  const saved = keychainGet(SERVICE, keyOf(site, email));
  let triedCreate = false;
  let triedSignIn = false;
  for (let round = 0; round < 6; round++) {
    const s = await snapshot(page);
    const kind = s ? authKind(s) : "none";
    if (!s || kind === "none") {
      if (triedCreate || triedSignIn) noteAccount(site, email, { lastUsedAt: new Date().toISOString(), company });
      return null;
    }
    const pw = keychainGet(SERVICE, keyOf(site, email)) ?? saved;
    if (kind === "email-first") {
      liveStep(`${company}: entering your email on the sign-in page…`);
      await fillAccountForm(s.frame, email, null);
      await clickByText(s.frame, /^(continue|next|sign ?in|log ?in)$/i);
      await settle(page);
      continue;
    }
    if (kind === "signin") {
      if (pw && !triedSignIn) {
        triedSignIn = true;
        liveStep(`${company}: signing in with the saved account…`);
        await fillAccountForm(s.frame, email, pw);
        await clickByText(s.frame, SIGNIN_BUTTON);
        await settle(page);
        const after = await snapshot(page);
        if (after && after.passwords && badLogin(after.text)) return `Couldn't sign in to ${site} with the saved password. Check it in the Accounts tab, or reset it on the site, then Retry. Nothing was sent.`;
        continue;
      }
      if (!triedCreate && (await clickByText(s.frame, CREATE_LINK))) {
        liveStep(`${company}: no account yet; opening "create account"…`);
        await settle(page);
        continue;
      }
      return triedSignIn
        ? `Couldn't get past ${site}'s sign-in page. The saved password is in the Accounts tab. Nothing was sent.`
        : `${site} wants you to sign in, and there's no saved account for it and no "create account" option the app could find. Create one on the site (save the password in the Accounts tab note), then Retry. Nothing was sent.`;
    }
    // Create the account.
    if (triedCreate) {
      const t = s.text;
      if (errorText(t)) {
        if (pw && !triedSignIn) {
          // The site already knows this email: sign in instead.
          if (await clickByText(s.frame, /^(sign ?in|log ?in)( instead| here)?$/i)) await settle(page);
          triedSignIn = true;
          continue;
        }
        const forgot = await clickByText(s.frame, FORGOT_LINK);
        return `${site} already has an account for ${email}, and its password isn't saved here.${forgot ? " The app opened \"forgot password\"; " : " "}Reset it on the site and add it in the Accounts tab, then Retry. Nothing was sent.`;
      }
      return `Couldn't create the account on ${site}: the sign-up form didn't go through. Its password is saved in the Accounts tab. Nothing was sent.`;
    }
    triedCreate = true;
    const newPw = pw ?? generatePassword(16);
    // Save first: if anything fails later, the password is never lost.
    keychainSet(keyOf(site, email), newPw);
    noteAccount(site, email, { company, url: jobUrl, verified: false, note: "created by auto-apply" });
    liveStep(`${company}: creating an account on ${site} (password saved in the Accounts tab)…`);
    const since = Date.now();
    await fillAccountForm(s.frame, email, newPw);
    await clickByText(s.frame, SIGNUP_BUTTON);
    await settle(page);
    const after = await snapshot(page);
    const v = await verifyByEmail(page, after?.frame ?? page.mainFrame(), since, company, site, jobUrl);
    if (v) return v;
    noteAccount(site, email, { verified: true, lastUsedAt: new Date().toISOString() });
  }
  return `Couldn't get past ${site}'s account pages after several tries. Any account created is in the Accounts tab. Nothing was sent.`;
}
