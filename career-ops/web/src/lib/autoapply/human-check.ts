/**
 * human-check.ts: "verify you are human" boxes (reCAPTCHA, hCaptcha, Cloudflare
 * Turnstile) on application forms (local fork addition).
 *
 * The automation never ticks or solves these itself: they exist to confirm a
 * person is there. Instead (setting "wait") it pauses, shows the form in the Auto
 * apply Live view (whose clicks go to the real page; no notification is sent), and carries on
 * the moment the check is passed. If nobody passes it in time, the job is left
 * in Needs you; nothing is sent.
 */
import fs from "node:fs";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";
import { liveHuman, liveStep } from "./live";

const WAIT_MS = 8 * 60_000;

const BOX = 'iframe[src*="recaptcha/api2/anchor"], iframe[src*="recaptcha/enterprise/anchor"], iframe[src*="hcaptcha.com"][src*="frame=checkbox"], .h-captcha iframe, .cf-turnstile, iframe[src*="challenges.cloudflare.com"]';
const CHALLENGE = 'iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"], iframe[src*="hcaptcha.com"][src*="frame=challenge"]';

/** A human check visible on the page: the checkbox widget, or (challenge) an open picture challenge. */
// The form (and its check) may sit in an iframe: look in every frame except the
// check's own (Google / hCaptcha / Cloudflare) frames.
const OWN = /google\.com\/recaptcha|recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com/;
const hostFrames = (page: Page) => page.frames().filter((f) => !OWN.test(f.url()));

async function anyFrame(page: Page, fn: (f: Frame) => Promise<boolean>): Promise<boolean> {
  // A frame that never got a document (still loading, blocked ad) never answers:
  // give each frame 1.5 s.
  for (const f of hostFrames(page)) {
    const hit = await Promise.race([fn(f).catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), 1500))]);
    if (hit) return true;
  }
  return false;
}

export async function humanCheckShown(page: Page, kind: "box" | "challenge" = "box"): Promise<boolean> {
  return anyFrame(page, (f) => f
    .evaluate((sel) => {
      const vis = (el: Element) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        const st = getComputedStyle(el as HTMLElement);
        return r.width > 40 && r.height > 20 && st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity || "1") > 0.05;
      };
      return Array.from(document.querySelectorAll(sel)).some(vis);
    }, kind === "box" ? BOX : CHALLENGE));
}

/** The page holds a passed-check token (what the site checks on Submit). */
async function humanCheckPassed(page: Page): Promise<boolean> {
  return anyFrame(page, (f) => f
    .evaluate(() => {
      const vals = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]')).map((e) => e.value.trim());
      return vals.length > 0 && vals.some((v) => v.length > 20);
    }));
}

/** Setting "Human check": "skip" (default) moves on at once, "wait" holds the job for the candidate. */
function waitsForCandidate(): boolean {
  try {
    return JSON.parse(fs.readFileSync(path.join(autoapplyDir(careerOpsRoot()), "settings.json"), "utf8")).humanCheck === "wait";
  } catch {
    return false;
  }
}

/**
 * If a human check is waiting on the page, wait for the candidate to pass it in
 * the Live view. Before Submit: an unticked checkbox widget. After Submit
 * (`afterSubmit`): an open picture challenge. Returns "none", "passed" or "timeout".
 */
export async function waitForHuman(page: Page, company: string, opts: { afterSubmit?: boolean } = {}): Promise<"none" | "passed" | "timeout"> {
  const kind = opts.afterSubmit ? "challenge" : "box";
  const pending = async () => (await humanCheckShown(page, kind)) && (opts.afterSubmit || !(await humanCheckPassed(page)));
  if (!(await pending())) return "none";
  // The app never ticks or solves the check. Unless the candidate chose to wait
  // for it, the job stops here (Needs you) and the queue moves on.
  if (!waitsForCandidate()) {
    liveStep(`${company}: a "verify you are human" check is on the form; skipping this job (Human check: skip).`);
    return "timeout";
  }
  const msg = `${company}: a "verify you are human" check is on the form. Open Auto apply → Live view and complete it yourself; submitting continues as soon as it's done (waiting up to ${WAIT_MS / 60_000} min).`;
  liveStep(msg);
  liveHuman(msg);
  const deadline = Date.now() + WAIT_MS;
  try {
    while (Date.now() < deadline) {
      await page.waitForTimeout(2000);
      if (page.isClosed()) return "timeout";
      if (!(await pending())) {
        liveStep("Human check done; continuing.");
        await page.waitForTimeout(800);
        return "passed";
      }
    }
    return "timeout";
  } finally {
    liveHuman(null);
  }
}
