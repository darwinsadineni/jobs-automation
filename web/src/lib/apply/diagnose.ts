import type { Page, Frame } from "playwright-core";
import type { ApplyField } from "./extract";
import type { ApplyIssue } from "./issue";
import { unsupportedAtsMessage, unsupportedInAppAts } from "./unsupported-ats.mjs";

export type { ApplyIssue };

// ─────────────────────────────────────────────────────────────────────────────
// Robust block/obstacle detection for the local Playwright form-interpreter.
// Through-line guard (from the robustness taxonomy): only ever ABORT when there
// is NO fillable form after settle — a captcha/cookie badge over a populated form
// is NOT a block. Abort-level categories require ≥2 independent signal classes.
// We never auto-solve a challenge; we hand the human a clear, actionable message.
// ─────────────────────────────────────────────────────────────────────────────

/** Cheapest + first check: the navigation Response status/headers. Returns a hard
 *  block for auth/forbidden/geo/rate-limit/server/not-found — before any DOM work. */
export function statusBlock(status: number | null | undefined, headers: Record<string, string>): ApplyIssue | null {
  if (!status) return null;
  const cf = headers["cf-ray"] || headers["cf-mitigated"] || headers["cf-request-id"];
  if (status === 401 || status === 407) return { level: "block", code: "auth-required", message: "This page needs you to sign in first. Open it directly, log in, then paste the application-form URL here." };
  if (status === 451) return { level: "block", code: "geo-block", message: "This page is blocked for legal/region reasons. We can't open the form here." };
  if (status === 403) return { level: "block", code: cf ? "bot-block" : "forbidden", message: cf ? "This page is behind a bot check. Open it directly in your browser, then paste the URL back here." : "This page returned “403 access denied”. Open it directly in your browser to check." };
  if (status === 429) return { level: "block", code: "rate-limited", message: "The site is rate-limiting requests right now. Wait a minute, then try again or open it directly." };
  if (status >= 500) return { level: "block", code: "server-error", message: `The site returned an error (status ${status}). Try again shortly, or open it directly.` };
  if (status === 404 || status === 410) return { level: "block", code: "not-found", message: "This posting is gone (404). It's likely closed, or the link is wrong." };
  return null;
}

// Cookie / consent banners. Local fork: always choose the LEAST access the
// banner allows (reject all / necessary only / save with optional categories
// off), and accept only when accepting is the sole way past it.
const CONSENT_ROOTS =
  '#onetrust-banner-sdk, #onetrust-consent-sdk, #CybotCookiebotDialog, #truste-consent-track, .qc-cmp2-container, #usercentrics-root, #didomi-host, .osano-cm-window, .cky-consent-container, #cookiescript_injected, .cc-window, #termly-code-snippet-support, [id*="cookie" i][class*="banner" i], [class*="cookie-consent" i], [class*="cookie-banner" i], [id*="cookie-banner" i], [aria-label*="cookie" i]';

/** Vendor "reject / necessary only" buttons (Playwright CSS pierces open shadow roots). */
const CONSENT_REJECT = [
  "#onetrust-reject-all-handler",
  ".ot-pc-refuse-all-handler",
  "#CybotCookiebotDialogBodyButtonDecline",
  "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll",
  '[data-testid="uc-deny-all-button"]',
  "#truste-consent-required",
  "#didomi-notice-disagree-button",
  ".osano-cm-denyAll",
  ".cky-btn-reject",
  '[data-tid="banner-decline"]',
  ".iubenda-cs-reject-btn",
  ".cmplz-deny",
  ".cm-btn-decline",
  "#cookiescript_reject",
  ".cc-deny",
  '.qc-cmp2-button[mode="secondary"]',
];
/** Vendor "save my choices" buttons, after optional categories are switched off. */
const CONSENT_SAVE = ["#onetrust-pc-sdk .save-preference-btn-handler", "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowallSelection", '[data-testid="uc-save-button"]', ".cky-btn-preferences", "#didomi-consent-popup .didomi-button-standard"];
const CONSENT_ACCEPT = ["#onetrust-accept-btn-handler", "#onetrust-button-accept-all", "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", "#CybotCookiebotDialogBodyButtonAccept", '.qc-cmp2-button[mode="primary"]', "#truste-consent-button", '[data-testid="uc-accept-all-button"]', ".cky-btn-accept", "#didomi-notice-agree-button"];

const REJECT_TEXT = /^(reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse( all)?|disagree|i decline|no,? thanks|(use |allow |accept )?(only )?(strictly )?(necessary|essential|required) (cookies )?(only)?|necessary only|essential only|only necessary( cookies)?|only essential( cookies)?|continue without (accepting|agreeing)|opt out)$/i;
const SETTINGS_TEXT = /^(cookie (settings|preferences)|manage (cookies|preferences|settings|choices|options)|customi[sz]e( settings)?|preferences|settings|more options|let me choose|show purposes)$/i;
const SAVE_TEXT = /^(save( (my )?(choices|preferences|settings))?|confirm (my )?(choices|preferences|selection)|save and (close|exit)|allow selection|accept selected)$/i;
const NOTICE_TEXT = /^(ok(ay)?|got it|i understand|understood|close|dismiss)$/i;
const ACCEPT_TEXT = /^(accept|allow|agree|i agree|accept all( cookies)?|allow all( cookies)?|accept cookies|accept and (close|continue))$/i;

type ConsentPick = "reject" | "settings" | "save" | "notice" | "close" | "accept";

/**
 * In every frame: find a visible button inside a cookie/consent container whose
 * text matches `kind`, tag it, and return its frame + selector. The container is
 * the nearest ancestor (6 levels) that talks about cookies, so form buttons
 * ("Decline to answer") are never picked.
 */
async function consentButton(page: Page, kind: ConsentPick) {
  const pattern = { reject: REJECT_TEXT, settings: SETTINGS_TEXT, save: SAVE_TEXT, notice: NOTICE_TEXT, accept: ACCEPT_TEXT, close: /^$/ }[kind];
  for (const fr of page.frames()) {
    const hit = await fr
      .evaluate(
        ({ src, flags, close }) => {
          const re = new RegExp(src, flags);
          const talksCookies = (el: Element | null) => {
            for (let i = 0; el && i < 14; i++, el = el.parentElement) {
              // Named for it (class="cookie-consent__button", id="onetrust-…"), or says so.
              const name = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
              if (/cookie|onetrust|cookiebot|usercentrics|didomi|osano|truste|qc-cmp|cky-|cc-window|termly/i.test(name)) return true;
              const t = (el as HTMLElement).innerText || "";
              if (t.length < 4000 && /\bcookies?\b|tracking technologies/i.test(t)) return true;
            }
            return false;
          };
          const vis = (el: Element) => {
            const r = (el as HTMLElement).getBoundingClientRect();
            const st = getComputedStyle(el as HTMLElement);
            return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
          };
          const els = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'));
          for (const el of els) {
            if (!vis(el) || (el as HTMLButtonElement).disabled) continue;
            const label = ((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
            const ok = close ? /^(close|dismiss|×|✕|x)$/i.test(label) || /close|dismiss/i.test(el.getAttribute("aria-label") || "") : re.test(label);
            if (!ok || !talksCookies(el)) continue;
            // Never a control that submits the application form itself.
            if (el.closest("form") && /submit|apply/i.test(label)) continue;
            el.setAttribute("data-co-consent", "1");
            return label;
          }
          return null;
        },
        { src: pattern.source, flags: pattern.flags, close: kind === "close" },
      )
      .catch(() => null);
    if (hit !== null) return { frame: fr, label: hit };
  }
  return null;
}

async function clickTagged(frame: Frame) {
  const el = frame.locator('[data-co-consent="1"]').first();
  await el.click({ timeout: 3000 }).catch(() => {});
  await frame.evaluate(() => document.querySelectorAll("[data-co-consent]").forEach((e) => e.removeAttribute("data-co-consent"))).catch(() => {});
}

async function clickFirstVisible(page: Page, sels: string[]): Promise<boolean> {
  for (const sel of sels) {
    const b = page.locator(sel).first();
    if ((await b.count().catch(() => 0)) && (await b.isVisible().catch(() => false))) {
      await b.click({ timeout: 2500 }).catch(() => {});
      return true;
    }
  }
  return false;
}

/** Switch off every optional consent toggle that is on (necessary ones are disabled). */
async function optionalTogglesOff(page: Page) {
  for (const fr of page.frames()) {
    await fr
      .evaluate(() => {
        const roots = Array.from(document.querySelectorAll('#onetrust-pc-sdk, #CybotCookiebotDialog, [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i], [role="dialog"]'));
        for (const r of roots) {
          if (!/cookie|consent|privacy/i.test((r as HTMLElement).innerText || "")) continue;
          for (const box of Array.from(r.querySelectorAll('input[type="checkbox"], [role="switch"]'))) {
            const input = box as HTMLInputElement;
            const on = input.checked ?? box.getAttribute("aria-checked") === "true";
            const disabled = input.disabled || box.getAttribute("aria-disabled") === "true";
            if (on && !disabled) (box as HTMLElement).click();
          }
        }
      })
      .catch(() => {});
  }
}

const bannerStillThere = async (page: Page) => {
  const root = page.locator(CONSENT_ROOTS).first();
  return (await root.count().catch(() => 0)) > 0 && (await root.isVisible().catch(() => false));
};

/**
 * Dismiss a cookie / consent banner with the least access it allows:
 * reject all / necessary only → settings with optional categories off → a
 * plain notice ("OK", close ✕) → accept only as the last resort. Never a hard
 * block; safe to call on every page.
 */
export async function dismissConsent(page: Page): Promise<ApplyIssue[]> {
  const done = (how: string): ApplyIssue[] => [{ level: "info", code: "consent-dismissed", message: `Cookie banner: ${how}.` }];
  try {
    // 1) Reject / necessary only.
    if (await clickFirstVisible(page, CONSENT_REJECT)) return done("rejected optional cookies");
    let b = await consentButton(page, "reject");
    if (b) {
      await clickTagged(b.frame);
      return done(`chose "${b.label}"`);
    }
    // 2) Preferences: open, switch optional categories off, save.
    b = await consentButton(page, "settings");
    if (b) {
      await clickTagged(b.frame);
      await page.waitForTimeout(800);
      if (await clickFirstVisible(page, CONSENT_REJECT)) return done("rejected optional cookies in the settings");
      const r = await consentButton(page, "reject");
      if (r) {
        await clickTagged(r.frame);
        return done(`chose "${r.label}" in the settings`);
      }
      await optionalTogglesOff(page);
      if (await clickFirstVisible(page, CONSENT_SAVE)) return done("saved with only necessary cookies");
      const sv = await consentButton(page, "save");
      if (sv) {
        await clickTagged(sv.frame);
        return done("saved with only necessary cookies");
      }
    }
    // 3) A notice with no choice: acknowledge or close it.
    for (const kind of ["notice", "close"] as const) {
      b = await consentButton(page, kind);
      if (b) {
        await clickTagged(b.frame);
        await page.waitForTimeout(300);
        if (!(await bannerStillThere(page))) return done(kind === "close" ? "closed it without accepting" : `acknowledged ("${b.label}")`);
      }
    }
    // 4) Accepting is the only way past it.
    if (!(await bannerStillThere(page)) && !(await consentButton(page, "accept"))) return [];
    if (await clickFirstVisible(page, CONSENT_ACCEPT)) return [{ level: "info", code: "consent-dismissed", message: "Cookie banner: it had no reject option, so it was accepted to reach the form." }];
    b = await consentButton(page, "accept");
    if (b) {
      await clickTagged(b.frame);
      return [{ level: "info", code: "consent-dismissed", message: `Cookie banner: it had no reject option, so "${b.label}" was clicked to reach the form.` }];
    }
  } catch {
    /* never let consent handling break the open */
  }
  return [];
}

/** Force same-tab navigation: many "Apply" links are <a target="_blank"> (e.g.
 *  openai.com → jobs.ashbyhq.com/…/application). Without this, clicking Apply
 *  opens a NEW tab we don't follow and the loop never reaches the form. We strip
 *  target=_blank in every frame so any click/navigation stays in OUR page. */
export async function dropNewTabs(page: Page): Promise<void> {
  for (const fr of page.frames()) {
    await fr
      .evaluate(() => {
        document.querySelectorAll('a[target="_blank"], a[target="_new"], form[target]').forEach((el) => el.removeAttribute("target"));
        // also neutralise window.open so JS "apply" handlers navigate in-tab
        try {
          (window as unknown as { open: (u?: string) => Window | null }).open = (u?: string) => {
            if (u) location.href = u;
            return null;
          };
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
  }
}

/** Absolute posting URL when this href is Workday, iCIMS, or UKG. */
async function blockedTriggerHref(page: Page, href: string | null): Promise<string | null> {
  if (!href) return null;
  let abs = href;
  try {
    abs = new URL(href, page.url()).href;
  } catch {
    return null;
  }
  const hit = await unsupportedInAppAts(abs);
  return hit ? hit.postingUrl : null;
}

type OpenPage = { url: () => string };

function pageUrl(candidate: OpenPage): string {
  try {
    return candidate.url() || "";
  } catch {
    return "";
  }
}

function contextPages(page: Page): OpenPage[] {
  try {
    const opened = page.context().pages();
    return Array.isArray(opened) ? opened : [];
  } catch {
    return [];
  }
}

function urlSnapshot(page: Page): Map<OpenPage, string> {
  const snap = new Map<OpenPage, string>();
  snap.set(page, pageUrl(page));
  for (const opened of contextPages(page)) snap.set(opened, pageUrl(opened));
  return snap;
}

async function blockedAmong(page: Page, candidates: OpenPage[]): Promise<string | null> {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const landed = pageUrl(candidate);
    if (!landed || seen.has(landed)) continue;
    seen.add(landed);
    const blocked = await blockedTriggerHref(page, landed);
    if (blocked) return blocked;
  }
  return null;
}

// Consent can leave another tab open. Only the main page, a new tab, or a tab
// whose URL changed during this Apply action can refuse the posting. A click
// can open its popup after click() returns, so that path looks a second time.
export async function blockedAfterAction(page: Page, before: Map<OpenPage, string>, retry: boolean): Promise<string | null> {
  const read = () => {
    const now = [page, ...contextPages(page)];
    const seen = new Set<OpenPage>();
    const changed: OpenPage[] = [];
    for (const candidate of now) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      if (candidate === page || !before.has(candidate) || before.get(candidate) !== pageUrl(candidate)) changed.push(candidate);
    }
    return blockedAmong(page, changed);
  };
  const first = await read();
  if (first || !retry) return first;
  await page.waitForTimeout(400).catch(() => {});
  return read();
}

export async function waitForBlankPopup(page: Page, before: Map<OpenPage, string>): Promise<void> {
  const pending = () => {
    const seen = new Set<OpenPage>();
    for (const candidate of contextPages(page)) {
      if (seen.has(candidate) || candidate === page || before.has(candidate)) continue;
      seen.add(candidate);
      const landed = pageUrl(candidate);
      if (!landed || landed === "about:blank") return true;
    }
    return false;
  };
  if (!pending()) return;
  await page.waitForTimeout(1000).catch(() => {});
}

/** SPA / apply-behind-a-button: if no form yet, click the first visible Apply CTA
 *  (NEVER a submit) to reveal the form. If it's an <a> with an application href,
 *  NAVIGATE there directly (robust vs popups). Returns true if it acted.
 *  A Workday, iCIMS, or UKG href is returned as `{ blocked }` and is not opened. */
export async function tryApplyTrigger(page: Page): Promise<boolean | { blocked: string } | { followed: Map<OpenPage, string> }> {
  try {
    // 1) Most reliable: an <a> linking straight to a known ATS application (e.g.
    //    openai.com → jobs.ashbyhq.com/…/application). Navigate there in-tab.
    const atsLink = page.locator('a[href*="ashbyhq"], a[href*="greenhouse"], a[href*="lever.co"], a[href*="smartrecruiters"], a[href*="workable"], a[href*="recruitee"], a[href*="bamboohr"], a[href*="jobvite"], a[href*="teamtailor"], a[href*="myworkdayjobs"], a[href*="myworkdaysite"], a[href*="icims.com"], a[href*="ultipro.com"], a[href*="ultipro.ca"], a[href*="/apply"], a[href*="/application"]').first();
    if (await atsLink.count().catch(() => 0)) {
      const href = await atsLink.getAttribute("href").catch(() => null);
      if (href && /^https?:\/\//i.test(href) && !/submit/i.test(href)) {
        const blocked = await blockedTriggerHref(page, href);
        // Local fork: a careers page also links to OTHER portals ("check your
        // application status" on Workday). Such a link is not this job's Apply
        // button: skip it (step 2 finds the real one) unless it says Apply.
        const text = await Promise.resolve()
          .then(() => atsLink.innerText())
          .catch(() => null);
        const notApply = typeof text === "string" && !/\bapply\b|start (your |my )?application/i.test(text);
        if (blocked && !notApply) return { blocked };
        if (!blocked) {
          const before = urlSnapshot(page);
          await page.goto(href, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
          const landed = await blockedAfterAction(page, before, false);
          if (landed) return { blocked: landed };
          return { followed: before };
        }
      }
    }
    // 2) Otherwise click a visible Apply CTA (never a submit). dropNewTabs() has
    //    already neutralised target=_blank / window.open so it stays in-tab.
    let t = page
      .getByRole("button", { name: /apply|start application|begin application/i })
      .or(page.getByRole("link", { name: /apply/i }))
      .first();
    if (!((await t.count().catch(() => 0)) && (await t.isVisible().catch(() => false)))) {
      // Local fork: the first match is often a hidden duplicate (the mobile
      // layout's button); use the first VISIBLE Apply control instead.
      const visible = await firstVisibleApply(page);
      if (visible) t = visible;
    }
    if ((await t.count().catch(() => 0)) && (await t.isVisible().catch(() => false))) {
      const label = (await t.innerText().catch(() => "")).toLowerCase();
      if (/submit|applied|withdraw/.test(label)) return false;
      const href = await t.getAttribute("href").catch(() => null);
      const blocked = await blockedTriggerHref(page, href);
      if (blocked) return { blocked };
      const before = urlSnapshot(page);
      await t.click({ timeout: 8000 }).catch(() => t.evaluate((e) => (e as HTMLElement).click()).catch(() => {}));
      const landed = await blockedAfterAction(page, before, true);
      if (landed) return { blocked: landed };
      return { followed: before };
    }
  } catch {
    /* ignore */
  }
  return false;
}

/** First visible "Apply" / "Start application" control on the page (local fork). */
async function firstVisibleApply(page: Page) {
  const APPLY = /^(apply( now| online| for (this|the) (job|position|role))?|start (your |my )?application|begin (your )?application|i'?m interested|apply to (this )?job)$/i;
  const cands = page.locator('button, a, [role="button"], input[type="button"]');
  const n = Math.min(await cands.count().catch(() => 0), 400);
  for (let i = 0; i < n; i++) {
    const c = cands.nth(i);
    if (!(await c.isVisible().catch(() => false))) continue;
    const label = ((await c.innerText().catch(() => "")) || (await c.getAttribute("aria-label").catch(() => "")) || (await c.getAttribute("value").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (APPLY.test(label)) return c;
  }
  return null;
}

/** When extraction yields 0 fields, classify WHY so we abort with the RIGHT
 *  message (bot-challenge vs login wall vs closed posting vs unsupported). */
export async function classifyEmpty(page: Page, url: string): Promise<ApplyIssue> {
  const sig = await page
    .evaluate(() => {
      const t = (document.title || "").toLowerCase();
      const body = (document.body?.innerText || "").toLowerCase().slice(0, 6000);
      const hasPassword = !!document.querySelector('input[type="password"]');
      const challengeDom = !!document.querySelector(
        '#challenge-running, #challenge-form, .cf-browser-verification, iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, #px-captcha, [class*="datadome" i], #cf-please-wait',
      );
      return { t, body, hasPassword, challengeDom };
    })
    .catch(() => ({ t: "", body: "", hasPassword: false, challengeDom: false }));

  const u = url.toLowerCase();
  const challTitle = /just a moment|checking your browser|one moment please|verifying you|attention required/.test(sig.t);
  const challUrl = /__cf_chl|challenges\.cloudflare\.com|\/cdn-cgi\/|datadome|px-captcha/.test(u);
  const challText = /(verify (you|that you)|are you human|not a robot|human verification|checking your browser|enable javascript and cookies)/.test(sig.body);
  if ([challTitle, challUrl, sig.challengeDom, challText].filter(Boolean).length >= 2) {
    return { level: "block", code: "bot-challenge", message: "This page is asking you to verify you're human before showing the form. Open it directly in your browser, complete the check, then paste the URL back here." };
  }
  if (sig.hasPassword || /\/(login|sign-?in|register|sign-?up|auth|account|mfa|2fa)(\/|$|\?)/.test(u)) {
    return { level: "block", code: "login-wall", message: "This page wants you to sign in or create an account first. Open it directly, log in, then paste the actual application-form URL here." };
  }
  if (/no longer accepting|position has been filled|posting is closed|no longer available|this (job|position|posting) (is |has )?(closed|expired|been filled)/.test(sig.body) || /not found|no longer|removed|closed/.test(sig.t)) {
    return { level: "block", code: "expired", message: "This job posting is closed or expired — it's no longer accepting applications." };
  }
  let landedUrl = "";
  try {
    landedUrl = page.url();
  } catch {
    landedUrl = "";
  }
  const blockedAts = (await unsupportedInAppAts(landedUrl)) || (await unsupportedInAppAts(url));
  if (blockedAts) {
    return { level: "block", code: blockedAts.vendor, message: unsupportedAtsMessage(blockedAts.label, true) };
  }
  if (/^(jobs|careers|empleos|empregos|all jobs|open (positions|roles)|search jobs|current openings)/i.test(sig.t) || /\/(jobs|careers|search|positions)\/?(\?|$)/.test(u)) {
    return { level: "block", code: "listing-page", message: "This looks like the careers listing, not a single application — the posting may have moved or closed. Open the specific job and paste its “Apply” URL." };
  }
  return { level: "block", code: "no-form", message: "Couldn't find a fillable form on this page. If it's a job description, open its “Apply” form and paste that URL." };
}

/** An INTERACTIVE captcha (a checkbox/widget the user must click) present on the
 *  form → warn. We deliberately IGNORE invisible reCAPTCHA v3 (the .grecaptcha-
 *  badge that's on nearly every ATS form and needs NO user action) so the warning
 *  isn't constant noise. */
export async function captchaWarning(page: Page): Promise<ApplyIssue | null> {
  const interactive = await page
    .evaluate(() => {
      const vis = (el: Element | null) => {
        if (!el) return false;
        const r = (el as HTMLElement).getBoundingClientRect();
        return (el as HTMLElement).offsetParent !== null && r.width > 40 && r.height > 20;
      };
      const some = (sel: string) => Array.from(document.querySelectorAll(sel)).some(vis);
      // v2 checkbox (anchor iframe / visible widget), hCaptcha checkbox, Turnstile widget.
      // NOT .grecaptcha-badge (invisible v3) and NOT the bare bframe.
      return (
        some('iframe[src*="recaptcha/api2/anchor"]') ||
        some('.g-recaptcha[data-size="normal"]') ||
        some('iframe[src*="hcaptcha.com"][src*="frame=checkbox"], .h-captcha iframe') ||
        some('.cf-turnstile')
      );
    })
    .catch(() => false);
  return interactive ? { level: "warn", code: "captcha-present", message: "This form has a captcha you'll need to tick — do it yourself on the real form at the end." } : null;
}

/** Conservatively detect a multi-STEP form (we only read/fill page 1) so we can
 *  set the user's expectation that they'll continue on the real form. Fires only
 *  on a "Step 1 of N" indicator, or a visible Next/Continue with NO Submit. */
export async function multiStepInfo(page: Page): Promise<ApplyIssue | null> {
  const ms = await page
    .evaluate(() => {
      const txt = (document.body?.innerText || "").toLowerCase();
      const stepText = /\b(step|page|stage)\s*\d+\s*(of|\/)\s*\d+/.test(txt);
      const vis = (el: Element) => (el as HTMLElement).offsetParent !== null;
      const btns = Array.from(document.querySelectorAll("button, a, [role=button]"));
      const label = (b: Element) => (b.textContent || "").replace(/\s+/g, " ").trim();
      const hasNext = btns.some((b) => vis(b) && /^(next|continue|save (and|&) continue|next step|continue to)\b/i.test(label(b)));
      const hasSubmit = btns.some((b) => vis(b) && /^(submit application|submit|send application|apply now)\b/i.test(label(b)));
      return (stepText || hasNext) && !hasSubmit;
    })
    .catch(() => false);
  return ms ? { level: "info", code: "multi-step", message: "This form has more than one step — after this page, you'll continue on the real form." } : null;
}

/** READ THE REAL FORM BACK after filling: did every answer land? required fields
 *  still empty? any validation error visible? — the self-verification a blind
 *  selector script can't do. Returns warnings to show BEFORE the human submits. */
export async function verifyFill(frame: Frame, fields: ApplyField[], answers: Record<string, string>): Promise<ApplyIssue[]> {
  const meta = fields.map((f) => ({ id: f.id, label: f.label || "this field", type: f.type, required: !!f.required, combobox: !!f.combobox }));
  type R = { mismatches: string[]; requiredEmpty: string[]; valErrors: string[] };
  const res = await frame
    .evaluate(
      ({ meta, answers }): R => {
        const norm = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
        const mismatches: string[] = [];
        const requiredEmpty: string[] = [];
        for (const f of meta) {
          const intended = answers[f.id];
          const el = document.querySelector(`[data-co-field="${f.id}"]`) as HTMLElement | null;
          if (!el) continue;
          if (f.type === "file") {
            // confirm a file actually landed on the input (the CV attach can fail
            // silently on a custom dropzone). Only warn if the field is required.
            const filesEl = el as HTMLInputElement;
            const has = !!(filesEl.files && filesEl.files.length > 0);
            if (f.required && !has) requiredEmpty.push(f.label);
            continue;
          }
          let actual = "";
          if (f.type === "checkbox") {
            actual = (el as HTMLInputElement).checked ? "true" : "";
          } else if (f.type === "radio") {
            const grp = Array.from(document.querySelectorAll(`[data-co-field="${f.id}"]`)) as HTMLInputElement[];
            actual = grp.some((r) => r.checked) ? "checked" : "";
          } else if (f.combobox) {
            // react-select keeps the chosen value in a sibling .select__single-value
            // (the tagged input stays empty). Read leniently: only conclude "empty"
            // when a placeholder is visibly shown — otherwise assume OK (never a
            // false "didn't land" warning).
            const shell = el.closest('[class*="select-shell" i], [class*="select__container" i], [class*="select__control" i], [class*="value-container" i]') || el.parentElement?.parentElement || el.parentElement;
            const sv = shell?.querySelector('.select__single-value, [class*="single-value" i], [class*="singleValue" i], [class*="multi-value" i]');
            const ph = shell?.querySelector('.select__placeholder, [class*="placeholder" i]');
            const svText = (sv?.textContent || "").trim();
            if (svText) actual = svText; // a value is shown
            else if (ph && (ph as HTMLElement).offsetParent !== null) actual = ""; // placeholder visible → empty
            else actual = intended || "ok"; // can't read reliably → don't flag
          } else {
            actual = (el as HTMLInputElement).value || "";
          }
          if (intended && intended.trim() && !norm(actual)) mismatches.push(f.label);
          else if (f.required && !norm(actual) && !(intended && intended.trim())) requiredEmpty.push(f.label);
        }
        const errSel = '[aria-invalid="true"], [role="alert"], [class*="error" i]:not([class*="clear" i]):not([class*="error-free" i])';
        const valErrors: string[] = [];
        for (const e of Array.from(document.querySelectorAll(errSel)) as HTMLElement[]) {
          const txt = (e.textContent || "").replace(/\s+/g, " ").trim();
          if (txt && txt.length > 2 && txt.length < 160 && e.offsetParent !== null) valErrors.push(txt);
        }
        return { mismatches, requiredEmpty, valErrors: Array.from(new Set(valErrors)).slice(0, 5) };
      },
      { meta, answers },
    )
    .catch(() => ({ mismatches: [], requiredEmpty: [], valErrors: [] }) as R);

  const out: ApplyIssue[] = [];
  if (res.mismatches.length) out.push({ level: "warn", code: "fill-mismatch", message: `These answers didn't seem to land on the real form — check them: ${res.mismatches.slice(0, 4).join(", ")}${res.mismatches.length > 4 ? "…" : ""}.` });
  if (res.requiredEmpty.length) out.push({ level: "warn", code: "required-empty", labels: res.requiredEmpty, message: `Required and still empty — you'll need to fill ${res.requiredEmpty.length > 1 ? "these" : "this"}: ${res.requiredEmpty.slice(0, 4).join(", ")}${res.requiredEmpty.length > 4 ? "…" : ""}.` });
  for (const v of res.valErrors) out.push({ level: "warn", code: "validation", message: `The form flagged: “${v}”.` });
  return out;
}
