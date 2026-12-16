import { test } from "node:test";
import assert from "node:assert/strict";
import { buildKnown, companyTitleKey, cutoffDay, hideReason, parseHistoryAdded, parsePipelineEntries, parseTrackerEntries, autoapplyUrls, withoutAutoapplied } from "../src/lib/known-jobs.mjs";

const norm = (u) => u.toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "");
const NOW = Date.parse("2026-11-13T15:00:00Z");

test("company+title key ignores case, punctuation and legal suffixes", () => {
  assert.equal(companyTitleKey("Acme, Inc.", "Sr. Data Analyst"), companyTitleKey("acme", "sr data analyst"));
  assert.equal(companyTitleKey("", "x"), "");
});

test("parses pipeline, tracker and scan-history sources", () => {
  const p = parsePipelineEntries("- [ ] https://a.com/1 | Acme | Data Analyst | NY\n- [x] https://b.com/2 | Beta | BI Analyst\nnot a row");
  assert.deepEqual(p.map((e) => e.url), ["https://a.com/1", "https://b.com/2"]);
  const t = parseTrackerEntries("| # | Date | Company | Role | Notes |\n|---|---|---|---|---|\n| 1 | 2026-11-11 | Valmont | Analyst | [link](https://v.com/job/9) |");
  assert.deepEqual(t, [{ url: "https://v.com/job/9", company: "Valmont", title: "Analyst" }]);
  const h = parseHistoryAdded("url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://c.com/3\t2026-11-11\tx\tAnalyst\tGamma\tadded\nhttps://d.com/4\t2026-11-11\tx\tIntern\tDelta\tskipped_title");
  assert.deepEqual(h.map((e) => e.url), ["https://c.com/3"]);
});

test("hides postings you already have, by URL or by company+title", () => {
  const known = buildKnown([[{ url: "https://a.com/1/", company: "Acme", title: "Data Analyst" }]], norm);
  const opts = { sinceDays: 1, now: NOW, normalize: norm };
  assert.equal(hideReason({ url: "https://A.com/1?utm=x", company: "Other", title: "Other", postedAt: "2026-11-13" }, known, opts), "known");
  assert.equal(hideReason({ url: "https://new.com/9", company: "ACME Inc", title: "Data Analyst", postedAt: "2026-11-13" }, known, opts), "known");
  assert.equal(hideReason({ url: "https://new.com/9", company: "Beta", title: "Data Analyst", postedAt: "2026-11-13" }, known, opts), null);
});

test("24h window keeps today and yesterday, drops older and undated postings", () => {
  const known = buildKnown([], norm);
  const opts = { sinceDays: 1, now: NOW, normalize: norm };
  assert.equal(cutoffDay(1, NOW), "2026-11-12");
  assert.equal(hideReason({ url: "u1", company: "a", title: "b", postedAt: "2026-11-13" }, known, opts), null);
  assert.equal(hideReason({ url: "u2", company: "a", title: "c", postedAt: "2026-11-12" }, known, opts), null);
  assert.equal(hideReason({ url: "u3", company: "a", title: "d", postedAt: "2026-11-10" }, known, opts), "stale");
  assert.equal(hideReason({ url: "u4", company: "a", title: "e", postedAt: Date.parse("2026-11-01") }, known, opts), "stale");
  assert.equal(hideReason({ url: "u5", company: "a", title: "f" }, known, opts), "undated");
  assert.equal(hideReason({ url: "u6", company: "a", title: "g" }, known, { ...opts, sinceDays: 0 }), null);
});

test("inbox rows already taken into auto-apply are removed", () => {
  const urls = autoapplyUrls(JSON.stringify({ jobs: [{ url: "https://a.com/1/" }] }));
  assert.deepEqual(withoutAutoapplied([{ url: "https://a.com/1" }, { url: "https://b.com/2" }], urls), [{ url: "https://b.com/2" }]);
  assert.equal(autoapplyUrls("not json").size, 0);
});
