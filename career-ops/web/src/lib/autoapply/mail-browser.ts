/**
 * mail-browser.ts: the candidate's email, signed in inside a hidden Chrome
 * that the Email tab shows in the UI (local fork addition).
 *
 * The candidate signs in once (Gmail, Outlook, Yahoo…) on the Email tab; the
 * session is kept in a Chrome profile under data/autoapply/mail-profile (git
 * ignored), so it survives restarts. Auto-apply then reads verification codes
 * and links from that mailbox (Gmail) when no IMAP app password is connected.
 * Read-only: it searches and opens messages, never sends, moves or deletes.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { careerOpsRoot } from "@/lib/career-ops";
import { assertSafeApplyUrl } from "@/lib/apply/url-guard.mjs";
import { autoapplyDir } from "./store.mjs";
import { extractCode, extractVerifyLink, extractLinkMatching, mailFitsCompany } from "./email-code.mjs";

type MailState = { blocked?: "google" | null; ctx: BrowserContext | null; page: Page | null; opening: Promise<BrowserContext> | null; frame: Buffer | null; frameAt: number; capturing: Promise<void> | null; idle: ReturnType<typeof setTimeout> | null; searching: boolean };
declare global {
  // eslint-disable-next-line no-var
  var __coMailBrowser: MailState | undefined;
  // eslint-disable-next-line no-var
  var __coMailChromeVer: string | undefined;
}
const S: MailState = (globalThis.__coMailBrowser ??= { ctx: null, page: null, opening: null, frame: null, frameAt: 0, capturing: null, idle: null, searching: false });

export const PROVIDERS: Record<string, string> = {
  gmail: "https://mail.google.com/mail/u/0/#inbox",
  outlook: "https://outlook.live.com/mail/0/",
  yahoo: "https://mail.yahoo.com/",
};

const root = () => careerOpsRoot();
const profileDir = () => path.join(autoapplyDir(root()), "mail-profile");
const stateFile = () => path.join(autoapplyDir(root()), "mail-browser.json");
type Saved = { provider: string; email: string; signedInAt: string } | null;

export function readMailAccount(): Saved {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return j?.provider ? j : null;
  } catch {
    return null;
  }
}
function saveAccount(a: Saved) {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  if (a) fs.writeFileSync(stateFile(), JSON.stringify(a, null, 1));
  else fs.rmSync(stateFile(), { force: true });
}

/** Close the browser after 10 idle minutes; the sign-in stays in the profile. */
function touch() {
  if (S.idle) clearTimeout(S.idle);
  S.idle = setTimeout(() => {
    if (S.searching) return touch();
    void closeMail();
  }, 10 * 60_000);
}

async function context(): Promise<BrowserContext> {
  if (S.ctx) return S.ctx;
  if (S.opening) return S.opening;
  S.opening = (async () => {
    fs.mkdirSync(profileDir(), { recursive: true });
    const opts = {
      headless: true,
      viewport: { width: 1280, height: 860 },
      locale: "en-US",
      args: ["--disable-blink-features=AutomationControlled"],
      ignoreDefaultArgs: ["--enable-automation"],
    };
    // A normal desktop Chrome user agent (not "HeadlessChrome"), so sign-in pages behave as usual.
    const ua = (ver: string) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`;
    const launch = (channel: boolean, ver?: string) => chromium.launchPersistentContext(profileDir(), { ...opts, ...(channel ? { channel: "chrome" } : {}), ...(ver ? { userAgent: ua(ver) } : {}) });
    let channel = true;
    let ctx: BrowserContext;
    try {
      ctx = await launch(true, globalThis.__coMailChromeVer);
    } catch {
      channel = false;
      ctx = await launch(false, globalThis.__coMailChromeVer);
    }
    if (!globalThis.__coMailChromeVer) {
      // First launch: learn the Chrome version, then relaunch with the matching user agent.
      const p = ctx.pages()[0] ?? (await ctx.newPage());
      const real = await p.evaluate(() => navigator.userAgent).catch(() => "");
      globalThis.__coMailChromeVer = real.match(/Chrome\/([\d.]+)/)?.[1] || "131.0.0.0";
      await ctx.close().catch(() => {});
      ctx = await launch(channel, globalThis.__coMailChromeVer);
    }
    await ctx.addInitScript(`Object.defineProperty(navigator, "webdriver", { get: () => undefined });`).catch(() => {});
    ctx.on("close", () => {
      S.ctx = null;
      S.page = null;
    });
    S.ctx = ctx;
    return ctx;
  })().finally(() => {
    S.opening = null;
  });
  return S.opening;
}

async function viewPage(): Promise<Page> {
  const ctx = await context();
  if (S.page && !S.page.isClosed()) return S.page;
  S.page = ctx.pages()[0] ?? (await ctx.newPage());
  return S.page;
}

export async function closeMail() {
  const ctx = S.ctx;
  S.ctx = null;
  S.page = null;
  S.frame = null;
  await ctx?.close().catch(() => {});
}

/** Open the email browser at a provider's inbox (or a URL). */
export async function openMail(target: string) {
  const url = PROVIDERS[target] ?? target;
  if (!/^https:\/\//i.test(url)) throw new Error("Only https:// addresses can be opened.");
  await assertSafeApplyUrl(url);
  const page = await viewPage();
  touch();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
  S.frameAt = 0;
  return mailStatus();
}

function detect(url: string, title: string): { provider: string; email: string } | null {
  const email = title.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0] ?? "";
  if (/^https:\/\/mail\.google\.com\/mail\//.test(url) && email) return { provider: "gmail", email };
  if (/^https:\/\/(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)\/mail\//.test(url)) return { provider: "outlook", email };
  if (/^https:\/\/mail\.yahoo\.com\/d\//.test(url)) return { provider: "yahoo", email };
  return null;
}

/** Google refuses sign-in from automated browsers; recognise its refusal page. */
const GOOGLE_BLOCK = /this browser or app may not be secure|couldn.t sign you in|try using a different browser|browser.*not supported/i;

export async function mailStatus() {
  const saved = readMailAccount();
  const page = S.page && !S.page.isClosed() ? S.page : null;
  let url = "";
  let title = "";
  let blocked: "google" | null = S.blocked ?? null;
  if (page) {
    url = page.url();
    title = await page.title().catch(() => "");
    if (/accounts\.google\.com/.test(url)) {
      const text = await page.locator("body").innerText({ timeout: 1500 }).catch(() => "");
      if (GOOGLE_BLOCK.test(text)) blocked = S.blocked = "google";
    }
    const d = detect(url, title);
    if (d && (d.provider !== saved?.provider || (d.email && d.email !== saved?.email))) saveAccount({ ...d, email: d.email || saved?.email || "", signedInAt: new Date().toISOString() });
  }
  if (readMailAccount()) blocked = S.blocked = null;
  return { open: !!page, url, title, account: readMailAccount(), blocked };
}

/** Sign out locally: forget the session (deletes the saved browser profile). */
export async function forgetMail() {
  await closeMail();
  fs.rmSync(profileDir(), { recursive: true, force: true });
  saveAccount(null);
}

export async function mailFrame(): Promise<Buffer | null> {
  const page = S.page;
  if (!page || page.isClosed()) return null;
  touch();
  if (Date.now() - S.frameAt < 400 && S.frame) return S.frame;
  if (!S.capturing) {
    S.capturing = page
      .screenshot({ type: "jpeg", quality: 60, timeout: 3000, animations: "allow", caret: "initial" })
      .then((b) => {
        S.frame = b;
        S.frameAt = Date.now();
      })
      .catch(() => {})
      .finally(() => {
        S.capturing = null;
      });
  }
  await S.capturing;
  return S.frame;
}

export type MailInput =
  | { action: "click"; x: number; y: number }
  | { action: "scroll"; dy: number }
  | { action: "type"; text: string }
  | { action: "key"; key: string }
  | { action: "back" }
  | { action: "reload" };

const KEYS = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Shift+Tab", " "]);

export async function mailInput(input: MailInput): Promise<boolean> {
  const page = S.page;
  if (!page || page.isClosed()) return false;
  touch();
  const vp = page.viewportSize() || { width: 1280, height: 860 };
  switch (input.action) {
    case "click":
      await page.mouse.click(Math.max(0, Math.min(1, Number(input.x))) * vp.width, Math.max(0, Math.min(1, Number(input.y))) * vp.height);
      break;
    case "scroll":
      await page.mouse.wheel(0, Math.max(-3000, Math.min(3000, Number(input.dy) || 0)));
      break;
    case "type":
      await page.keyboard.type(String(input.text ?? "").slice(0, 500));
      break;
    case "key":
      if (!KEYS.has(input.key)) return false;
      await page.keyboard.press(input.key === " " ? "Space" : input.key);
      break;
    case "back":
      await page.goBack({ timeout: 15_000 }).catch(() => {});
      break;
    case "reload":
      await page.reload({ timeout: 30_000 }).catch(() => {});
      break;
    default:
      return false;
  }
  S.frameAt = 0;
  return true;
}

export type BrowserMail = { code: string | null; link: string | null; from: string; subject: string; date: string };

/** Signed in to Gmail in the email browser, so codes can be read from it. */
export function mailBrowserReady(): boolean {
  return readMailAccount()?.provider === "gmail";
}

// Never a mail addressed to another company (its code would be wrong for this form).
const relevant = (hint: string | undefined, from: string, subject: string, text: string) =>
  !hint || (mailFitsCompany(hint, from, subject, text) !== "other" && (new RegExp(hint.replace(/[^A-Za-z0-9]+/g, ".?"), "i").test(`${from} ${subject} ${text}`) || /greenhouse|workday|lever|ashby|icims|smartrecruiters|paylocity|verif|security code/i.test(`${from} ${subject}`)));

/**
 * Newest Gmail message since `sinceMs` with a code or a verify link, read in a
 * background tab of the signed-in email browser (the visible tab is untouched).
 */
export async function findVerificationInBrowser(sinceMs: number, hint?: string, linkPattern?: RegExp): Promise<BrowserMail | null> {
  if (!mailBrowserReady() || S.searching) return null;
  S.searching = true;
  let tab: Page | null = null;
  try {
    const ctx = await context();
    touch();
    tab = await ctx.newPage();
    const q = `in:anywhere newer_than:2d (code OR passcode OR verify OR verification OR confirm OR "one-time" OR activate OR reset OR password OR workday)`;
    await tab.goto(`https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (!/mail\.google\.com\/mail\//.test(tab.url())) {
      // Signed out (cookie expired): ask for a new sign-in on the Email tab.
      saveAccount(null);
      return null;
    }
    const rows = tab.locator('div[role="main"] tr.zA');
    await rows.first().waitFor({ timeout: 20_000 }).catch(() => {});
    const n = Math.min(await rows.count(), 8);
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const when = Date.parse((await row.locator("td.xW span[title], span.xW span[title]").first().getAttribute("title", { timeout: 2000 }).catch(() => null)) || "");
      if (Number.isFinite(when) && when < sinceMs - 2 * 60_000) continue;
      await row.click({ timeout: 5000 }).catch(() => {});
      const body = tab.locator(".a3s:visible").last();
      if (!(await body.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false))) {
        await tab.goBack().catch(() => {});
        continue;
      }
      const subject = (await tab.locator("h2.hP").first().innerText({ timeout: 2000 }).catch(() => "")).trim();
      const from = (await tab.locator("span.gD").last().getAttribute("email", { timeout: 2000 }).catch(() => "")) || "";
      const text = await body.innerText({ timeout: 3000 }).catch(() => "");
      const html = await body.innerHTML({ timeout: 3000 }).catch(() => "");
      await tab.goBack().catch(() => {});
      await rows.first().waitFor({ timeout: 10_000 }).catch(() => {});
      if (!relevant(hint, from, subject, text)) continue;
      if (linkPattern) {
        const want = extractLinkMatching(html, text, linkPattern);
        if (want) return { code: null, link: want, from, subject, date: new Date(Number.isFinite(when) ? when : Date.now()).toISOString() };
        continue;
      }
      const code = extractCode(subject, text);
      const link = extractVerifyLink(html, text);
      if (code || link) return { code, link, from, subject, date: new Date(Number.isFinite(when) ? when : Date.now()).toISOString() };
    }
    return null;
  } finally {
    S.searching = false;
    await tab?.close().catch(() => {});
  }
}

/** Open a verification / activation link in the signed-in email browser. */
export async function openVerifyLink(link: string): Promise<string> {
  await assertSafeApplyUrl(link);
  const ctx = await context();
  touch();
  const tab = await ctx.newPage();
  try {
    await tab.goto(link, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await tab.waitForTimeout(2500);
    return (await tab.locator("body").innerText({ timeout: 3000 }).catch(() => "")).slice(0, 300);
  } finally {
    await tab.close().catch(() => {});
  }
}
