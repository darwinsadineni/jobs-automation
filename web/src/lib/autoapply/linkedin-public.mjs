/**
 * linkedin-public.mjs: read LinkedIn's PUBLIC (signed-out) job page for the
 * employer's own apply link (local fork addition). Pure parsing, so it can be
 * tested; the fetch happens in linkedin-alerts.ts. Never signs in.
 */

const decode = (s) =>
  String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();

/**
 * @param {string} html  the signed-out page for https://www.linkedin.com/jobs/view/{id}
 * @returns {{ applyUrl: string|null, company: string, title: string, location: string, postedAt: string, easyApply: boolean, loginWall: boolean }}
 */
export function parseLinkedInJobPage(html) {
  const h = String(html || "");
  const loginWall = /authwall|join linkedin to see|sign in to view/i.test(h) && !/top-card-layout__title/.test(h);
  // Off-site apply: <code id="applyUrl"><!--"https://www.linkedin.com/jobs/view/externalApply/123?url=https%3A%2F%2F…"--></code>
  let applyUrl = null;
  const code = h.match(/<code[^>]*id="applyUrl"[^>]*>\s*<!--\s*"([^"]+)"\s*-->/i);
  if (code) {
    const raw = decode(code[1]);
    try {
      const u = new URL(raw);
      const target = u.searchParams.get("url");
      applyUrl = target ? decodeURIComponent(target) : /linkedin\.com/i.test(u.hostname) ? null : raw;
    } catch {
      applyUrl = null;
    }
  }
  if (applyUrl && /linkedin\.com/i.test(applyUrl)) applyUrl = null;
  const title = decode(h.match(/<h1[^>]*top-card-layout__title[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "")) || decode(h.match(/<meta property="og:title" content="([^"]+)"/i)?.[1]).replace(/\s*\|\s*LinkedIn$/i, "");
  const company = decode(h.match(/topcard__org-name-link[^>]*>([\s\S]*?)<\/a>/i)?.[1]?.replace(/<[^>]+>/g, "")) || decode(h.match(/"hiringOrganization"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/i)?.[1]);
  const location = decode(h.match(/topcard__flavor--bullet[^>]*>([\s\S]*?)<\/span>/i)?.[1]?.replace(/<[^>]+>/g, ""));
  const posted = h.match(/"datePosted"\s*:\s*"(\d{4}-\d{2}-\d{2})/i)?.[1] || "";
  const easyApply = !applyUrl && /easy apply|apply-button--default|jobs-apply-button/i.test(h);
  return { applyUrl, company, title, location, postedAt: posted, easyApply, loginWall };
}
