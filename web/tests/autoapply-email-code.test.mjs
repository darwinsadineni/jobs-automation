import { test } from "node:test";
import assert from "node:assert/strict";
import { extractCode, extractVerifyLink, htmlToText } from "../src/lib/autoapply/email-code.mjs";

test("reads the code from an HTML-only Greenhouse email (no plain-text part)", () => {
  const html = '<html><head><style>p{color:red}</style></head><body><p>Copy and paste this code into the security code field on your application:</p><h1 style="x">Xk3P9qLm</h1><p>After you enter the code, resubmit your application.</p><p>&copy; 2026 Greenhouse</p></body></html>';
  assert.equal(extractCode("Security code for your application to Acme", htmlToText(html)), "Xk3P9qLm");
});

test("takes an all-letter code that follows 'code …:'", () => {
  assert.equal(extractCode("Security code for your application to Acme", "Copy and paste this code into the security code field on your application: XkqPbqLm After you enter the code, resubmit."), "XkqPbqLm");
  assert.equal(extractCode("Hello", "Your code: application"), null);
});

test("finds a Greenhouse-style security code", () => {
  const body = "Copy and paste this code into the security code field on your application:\n\n  Xk3P9qLm\n\nThis code expires in 15 minutes.";
  assert.equal(extractCode("Security code for your application to Acme", body), "Xk3P9qLm");
});

test("finds a numeric one-time code and ignores years and words", () => {
  assert.equal(extractCode("Your verification code is 482913", "© 2026 Workday"), "482913");
  assert.equal(extractCode("Welcome", "Thanks for applying in 2026. Your application was received."), null);
});

test("finds a verify-email link but not an unsubscribe link", () => {
  const html = '<a href="https://x.com/unsubscribe?u=1">unsub</a> <a href="https://acme.wd1.myworkdayjobs.com/verify?token=abc&amp;x=1">Verify</a>';
  assert.equal(extractVerifyLink(html, ""), "https://acme.wd1.myworkdayjobs.com/verify?token=abc&x=1");
});

test("mailFitsCompany picks this company's code mail, never another's", async () => {
  const { mailFitsCompany } = await import("../src/lib/autoapply/email-code.mjs");
  const gh = "Greenhouse <no-reply@us.greenhouse-mail.io>";
  assert.equal(mailFitsCompany("Pacific Fusion", gh, "Security code for your application to Pacific Fusion", ""), "match");
  assert.equal(mailFitsCompany("Pacific Fusion", gh, "Security code for your application to Seneca Holdings", ""), "other");
  assert.equal(mailFitsCompany("vectranetworks", gh, "Security code for your application to Vectra", ""), "match");
  assert.equal(mailFitsCompany("jobsatphamily", gh, "Security code for your application to Phamily", ""), "match");
  assert.equal(mailFitsCompany("Acme", "no-reply@example.com", "Your verification code", "Your code is 482913"), "unknown");
});
