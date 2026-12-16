/**
 * page-jd.ts: read a job description from the posting page itself, in a
 * hidden headless Chrome (local fork addition). Used by the matcher when the
 * ATS has no description API (Workday and other JS-rendered career sites), so
 * those postings get real skill tags and pay too. Read-only: loads the page
 * and reads text, never clicks Apply.
 */
import { chromium, type Browser } from "playwright-core";
import { assertSafeApplyUrl } from "@/lib/apply/url-guard.mjs";

declare global {
  // eslint-disable-next-line no-var
  var __coJdBrowser: Browser | undefined;
  // eslint-disable-next-line no-var
  var __coJdIdle: ReturnType<typeof setTimeout> | undefined;
}

async function browser(): Promise<Browser> {
  const b = globalThis.__coJdBrowser;
  if (b && b.isConnected()) return b;
  let nb: Browser;
  try {
    nb = await chromium.launch({ channel: "chrome", headless: true, args: ["--disable-blink-features=AutomationControlled"] });
  } catch {
    nb = await chromium.launch({ headless: true });
  }
  globalThis.__coJdBrowser = nb;
  return nb;
}

/** Close the browser after two idle minutes. */
function armIdleClose() {
  if (globalThis.__coJdIdle) clearTimeout(globalThis.__coJdIdle);
  globalThis.__coJdIdle = setTimeout(() => {
    const b = globalThis.__coJdBrowser;
    globalThis.__coJdBrowser = undefined;
    void b?.close().catch(() => {});
  }, 120_000);
}

// Where common career sites put the description; the first one with real text wins.
const DESCRIPTION = [
  '[data-automation-id="jobPostingDescription"]', // Workday
  '[data-automation-id="job-posting-details"]',
  ".job-description, #job-description, [class*='jobDescription' i], [class*='job-description' i]",
  "#content, .content, [class*='posting' i], article, main",
];

export async function pageJobText(url: string, timeoutMs = 30_000): Promise<string> {
  await assertSafeApplyUrl(url);
  const b = await browser();
  if (globalThis.__coJdIdle) clearTimeout(globalThis.__coJdIdle);
  const ver = b.version().split(" ").pop() || b.version();
  const ctx = await b.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
    userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`,
  });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    // JS-rendered sites (Workday) fill the description in after load.
    await page.waitForSelector(DESCRIPTION.slice(0, 3).join(", "), { timeout: 12_000 }).catch(() => {});
    await page.waitForTimeout(800);
    for (const sel of DESCRIPTION) {
      const t = await page
        .locator(sel)
        .first()
        .innerText({ timeout: 2_000 })
        .catch(() => "");
      if (t.trim().length > 400) return t.trim();
    }
    return (await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "")).trim();
  } finally {
    await ctx.close().catch(() => {});
    armIdleClose();
  }
}

export type PageJobInfo = { title: string; company: string; location: string; text: string };

/** Company name from a job-board link (boards.greenhouse.io/acme → acme). */
export function companyFromUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split("/").filter(Boolean);
  if (/(^|\.)greenhouse\.io$|lever\.co$|ashbyhq\.com$|smartrecruiters\.com$|workable\.com$|breezy\.hr$|jobvite\.com$/.test(host) && seg[0] && seg[0] !== "embed") return seg[0];
  if (/myworkdayjobs\.com$/.test(host)) return host.split(".")[0];
  const parts = host.replace(/^(www|careers|jobs|job|apply|boards|recruiting)\./, "").split(".");
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0] || "";
}

/** Title, company and location of a posting, read from its page (JSON-LD first). */
export async function pageJobInfo(url: string, timeoutMs = 30_000): Promise<PageJobInfo> {
  await assertSafeApplyUrl(url);
  const b = await browser();
  if (globalThis.__coJdIdle) clearTimeout(globalThis.__coJdIdle);
  const ver = b.version().split(" ").pop() || b.version();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US", userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36` });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    await page.waitForSelector(DESCRIPTION.slice(0, 3).join(", "), { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(800);
    const meta = await page.evaluate(() => {
      const out = { title: "", company: "", location: "" };
      for (const s of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
        try {
          const raw = JSON.parse(s.textContent || "null");
          const list = Array.isArray(raw) ? raw : raw?.["@graph"] ?? [raw];
          const jp = list.find((x: { "@type"?: string }) => x && x["@type"] === "JobPosting");
          if (jp) {
            out.title = String(jp.title || "");
            out.company = String(jp.hiringOrganization?.name || "");
            const loc = Array.isArray(jp.jobLocation) ? jp.jobLocation[0] : jp.jobLocation;
            const a = loc?.address || {};
            out.location = [a.addressLocality, a.addressRegion].filter(Boolean).join(", ");
            break;
          }
        } catch {
          /* not JSON */
        }
      }
      const og = (p: string) => document.querySelector(`meta[property="${p}"]`)?.getAttribute("content") || "";
      if (!out.title) out.title = document.querySelector("h1")?.textContent?.trim() || og("og:title") || document.title;
      if (!out.company) out.company = og("og:site_name");
      return out;
    });
    let text = "";
    for (const sel of DESCRIPTION) {
      const t = await page.locator(sel).first().innerText({ timeout: 2_000 }).catch(() => "");
      if (t.trim().length > 400) {
        text = t.trim();
        break;
      }
    }
    const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);
    return { title: clean(meta.title), company: clean(meta.company), location: clean(meta.location), text };
  } finally {
    await ctx.close().catch(() => {});
    armIdleClose();
  }
}
