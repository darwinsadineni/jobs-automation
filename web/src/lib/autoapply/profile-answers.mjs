/**
 * profile-answers.mjs: deterministic answers for identity/contact fields, read
 * straight from config/profile.yml (local fork addition). No AI involved, so
 * name, email, phone and links are always exact.
 *
 * Plain .mjs so `node --test` can import it.
 */
import fs from "node:fs";
import path from "node:path";
import { load as yamlLoad } from "js-yaml";
import { applicationEmail } from "./application-email.mjs";

/** @returns {Record<string,string>} flat identity values (missing ones omitted) */
export function readIdentity(root) {
  let doc = {};
  try {
    doc = yamlLoad(fs.readFileSync(path.join(root, "config", "profile.yml"), "utf8")) || {};
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const c = doc.candidate || {};
  const loc = doc.location || {};
  const full = String(c.full_name || "").trim();
  const parts = full.split(/\s+/);
  const [cityFromLoc, stateFromLoc] = String(c.location || "").split(",").map((s) => s.trim());
  const out = {
    full_name: full,
    first_name: parts[0] || "",
    last_name: parts.length > 1 ? parts.slice(1).join(" ") : "",
    // Forms use the application email (Email tab); the resume keeps its own.
    email: applicationEmail(root, c.email || "").email,
    resume_email: c.email || "",
    phone: c.phone || "",
    linkedin: c.linkedin || "",
    github: c.github || "",
    website: c.portfolio_url || c.github || "",
    city: loc.city || cityFromLoc || "",
    state: stateFromLoc || "",
    country: loc.country || "",
    location: c.location || "",
    // Sensitive answers, ONLY when the candidate wrote them in profile.yml.
    work_auth_us: (Array.isArray(loc.authorized_in) && loc.authorized_in.some((x) => /united states|^us(a)?$/i.test(String(x)))) ? "Yes" : "",
    sponsorship: loc.needs_sponsorship === true || /will require|need(s)? (employer )?sponsor/i.test(String(loc.visa_status || "")) ? "Yes" : "",
    salary: formatRange(doc.compensation?.target_range, doc.compensation?.currency),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => String(v).trim()));
}

/** "90000-130000", "USD" → "$90,000 - $130,000" (other currencies keep their code). */
function formatRange(range, currency) {
  const nums = String(range || "").match(/\d[\d,]*/g);
  if (!nums) return "";
  const fmt = (n) => Number(n.replace(/,/g, "")).toLocaleString("en-US");
  const cur = String(currency || "USD").toUpperCase();
  const pre = cur === "USD" ? "$" : "";
  const post = cur === "USD" ? "" : ` ${cur}`;
  return nums.length > 1 ? `${pre}${fmt(nums[0])} - ${pre}${fmt(nums[1])}${post}` : `${pre}${fmt(nums[0])}${post}`;
}

// label pattern → identity key. First match wins; order matters.
const RULES = [
  [/require.*sponsor|sponsor(ship)?.*(require|need)|need.*sponsor|visa sponsorship/i, "sponsorship"],
  [/(legally )?authori[sz]ed to work in the (united states|u\.?s\.?)/i, "work_auth_us"],
  [/desired (salary|pay|compensation)|salary (expectation|requirement|range)|expected (salary|compensation)|compensation expectation/i, "salary"],
  [/^\s*(legal\s+)?first\s*name|given name|^preferred first/i, "first_name"],
  [/^\s*(legal\s+)?last\s*name|surname|family name/i, "last_name"],
  [/^\s*(full\s+)?name\s*\*?$|^your name/i, "full_name"],
  [/e-?mail/i, "email"],
  [/phone|mobile|cell/i, "phone"],
  [/linkedin/i, "linkedin"],
  [/github/i, "github"],
  [/website|portfolio|personal (site|url)/i, "website"],
  [/^\s*(home\s+)?country\b|country of residence/i, "country"],
  [/^(please provide )?(home )?state\b|province|^state\/|region\b/i, "state"],
  [/^(please provide )?(home )?city\b|location \(city\)/i, "city"],
  [/^\s*(current\s+)?location\s*\*?$|where are you (currently )?(based|located)/i, "location"],
];

/** Pick a select option that equals or contains the wanted value. */
function matchOption(options, want) {
  const w = want.toLowerCase();
  const alias = { "united states": ["united states of america", "usa", "us", "u.s."] }[w] || [];
  return (
    options.find((o) => o.toLowerCase() === w) ||
    options.find((o) => alias.includes(o.toLowerCase())) ||
    options.find((o) => o.toLowerCase().startsWith(w)) ||
    options.find((o) => o.toLowerCase().includes(w)) ||
    null
  );
}

/**
 * @param {{label:string,type:string,options?:string[],combobox?:boolean}} field
 * @param {Record<string,string>} id identity from readIdentity()
 * @returns {string|null}
 */
export function profileAnswer(field, id) {
  if (field.type === "file" || field.type === "checkbox" || field.type === "radio") return null;
  const label = String(field.label || "");
  for (const [re, key] of RULES) {
    if (!re.test(label)) continue;
    const v = id[key];
    if (!v) return null;
    if (field.options && field.options.length) return matchOption(field.options, v);
    return v; // free text or a typeahead combobox: type the value
  }
  return null;
}
