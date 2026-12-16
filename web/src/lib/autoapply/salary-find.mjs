/**
 * salary-find.mjs: the pay range a job description states, as display text
 * (local fork addition). "$120,000 - $150,000", "$45/hr", "$120K–$150K/yr".
 * Returns "" when the description names no pay. Pure for `node --test`.
 */

const MONEY = String.raw`\$\s?\d{1,3}(?:[,.]\d{3})*(?:\.\d+)?\s?[kK]?`;
const RANGE = new RegExp(String.raw`(${MONEY})\s*(?:-|–|—|to)\s*(${MONEY})(\s*(?:USD|usd))?(\s*(?:\/\s?|per\s+)(?:year|yr|annum|annually|hour|hr|hourly))?`, "g");
const SINGLE = new RegExp(String.raw`(${MONEY})(\s*(?:USD|usd))?\s*(?:\/\s?|per\s+)(year|yr|annum|hour|hr)`, "g");

const amount = (s) => {
  const k = /k$/i.test(s.trim());
  const n = Number(s.replace(/[^0-9.]/g, "").replace(/\.(?=\d{3}(\D|$))/g, ""));
  return k ? n * 1000 : n;
};
const tidy = (s) => s.replace(/\s+/g, " ").replace(/\s?([–—-])\s?/, " - ").trim();

export function findSalary(text) {
  const t = String(text || "");
  // Prefer a range near a pay word; fall back to any plausible range.
  const ranges = [...t.matchAll(RANGE)].filter((m) => {
    const lo = amount(m[1]);
    const hi = amount(m[2]);
    return lo > 0 && hi >= lo && (hi >= 15 && (hi <= 500 || hi >= 10_000));
  });
  const nearPay = ranges.find((m) => /salary|pay|compensation|base|range|wage|rate|annual/i.test(t.slice(Math.max(0, m.index - 160), m.index)));
  const pick = nearPay || ranges[0];
  if (pick) {
    const per = (pick[4] || "").trim() || (amount(pick[2]) <= 500 ? "/hr" : "");
    return tidy(`${pick[1]} - ${pick[2]}${per ? ` ${per.replace(/^per\s+/, "/")}` : ""}`).replace(/ \/ ?/, "/");
  }
  const single = [...t.matchAll(SINGLE)][0];
  return single ? tidy(`${single[1]}/${single[3]}`) : "";
}
