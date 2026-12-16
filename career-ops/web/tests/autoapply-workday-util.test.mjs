import { test } from "node:test";
import assert from "node:assert/strict";
import { workdayHost, isWorkdayUrl, generatePassword, verifyLinkPattern, resetLinkPattern, isPlaceholder, todayMDY } from "../src/lib/autoapply/workday-util.mjs";
import { extractLinkMatching } from "../src/lib/autoapply/email-code.mjs";

test("tenant host and Workday detection", () => {
  assert.equal(workdayHost("https://acrisure.wd1.myworkdayjobs.com/en-US/acrisure/job/x"), "acrisure.wd1.myworkdayjobs.com");
  assert.equal(isWorkdayUrl("https://acme.wd5.myworkdayjobs.com/careers/job/1"), true);
  assert.equal(isWorkdayUrl("https://boards.greenhouse.io/acme/jobs/1"), false);
  assert.equal(isWorkdayUrl("https://notmyworkdayjobs.com/x"), false);
});

test("generated passwords meet Workday's rules and differ", () => {
  for (let i = 0; i < 50; i++) {
    const p = generatePassword();
    assert.equal(p.length, 16);
    assert.match(p, /[A-Z]/);
    assert.match(p, /[a-z]/);
    assert.match(p, /[0-9]/);
    assert.match(p, /[!@#$%^&*]/);
  }
  assert.notEqual(generatePassword(), generatePassword());
});

test("activation and reset links are told apart", () => {
  const host = "acrisure.wd1.myworkdayjobs.com";
  const html = '<a href="https://acrisure.wd1.myworkdayjobs.com/acrisure/activate/abc123">Verify Account</a> <a href="https://acrisure.wd1.myworkdayjobs.com/acrisure/passwordreset/xyz">Reset</a> <a href="https://www.workday.com/privacy">privacy</a>';
  assert.equal(extractLinkMatching(html, "", verifyLinkPattern(host)), "https://acrisure.wd1.myworkdayjobs.com/acrisure/activate/abc123");
  assert.equal(extractLinkMatching(html, "", resetLinkPattern(host)), "https://acrisure.wd1.myworkdayjobs.com/acrisure/passwordreset/xyz");
  assert.equal(extractLinkMatching('<a href="https://example.com/activate/1">x</a>', "", verifyLinkPattern(host)), null);
});

test("placeholders and dates", () => {
  assert.equal(isPlaceholder("Select One"), true);
  assert.equal(isPlaceholder(""), true);
  assert.equal(isPlaceholder("United States of America"), false);
  assert.equal(todayMDY(new Date(2026, 10, 5)), "11/05/2026");
});
