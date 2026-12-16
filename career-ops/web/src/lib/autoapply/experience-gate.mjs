/**
 * experience-gate.mjs: "don't auto apply to jobs that need more than N years"
 * (local fork addition). Pure, so `node --test` can check it. The posting's
 * years are read by the root jd-years.mjs (parseYearsRequirement).
 */

/**
 * @param {{ status?: string, min?: number|null, display?: string, mentions?: { floor: number, kind: string, scope: string, quote?: string }[] } | null | undefined} req
 * @param {number} maxYears
 * @returns {string | null} the reason to skip, or null to go ahead
 */
export function yearsGate(req, maxYears) {
  if (!req || req.status !== "stated" || req.min == null) return null; // nothing clear stated: apply
  if (!(req.min > maxYears)) return null;
  const m = (req.mentions || []).find((x) => x.floor === req.min && x.scope === "overall" && (x.kind === "required" || x.kind === "unclear"));
  const quote = m?.quote ? `: "${String(m.quote).replace(/\s+/g, " ").slice(0, 160)}"` : "";
  return `Skipped: the posting asks for ${req.display || `${req.min}+`} years of experience, more than your limit of ${maxYears}${quote}`;
}
