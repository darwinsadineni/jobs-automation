import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  jobId, atsOf, enqueue, readQueue, updateJob, parsePipeline,
  normalizeQuestion, saveAnswers, readAnswerBank, bankAnswer, isSensitive,
} from "../src/lib/autoapply/store.mjs";

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "autoapply-"));

test("jobId ignores query string and trailing slash", () => {
  assert.equal(jobId("https://jobs.lever.co/acme/123/?utm=x"), jobId("https://jobs.lever.co/acme/123"));
  assert.notEqual(jobId("https://jobs.lever.co/acme/123"), jobId("https://jobs.lever.co/acme/124"));
});

test("atsOf recognises the supported vendors", () => {
  assert.equal(atsOf("https://job-boards.greenhouse.io/acme/jobs/1"), "greenhouse");
  assert.equal(atsOf("https://jobs.lever.co/acme/1"), "lever");
  assert.equal(atsOf("https://jobs.ashbyhq.com/acme/1"), "ashby");
  assert.equal(atsOf("https://acme.wd1.myworkdayjobs.com/x"), "workday");
  assert.equal(atsOf("not a url"), "other");
});

test("enqueue dedups and updateJob validates status", () => {
  const root = tmpRoot();
  assert.equal(enqueue(root, [{ url: "https://jobs.lever.co/a/1" }, { url: "https://jobs.lever.co/a/1/" }]), 1);
  assert.equal(enqueue(root, [{ url: "https://jobs.lever.co/a/1" }]), 0);
  const [j] = readQueue(root);
  assert.equal(j.status, "pending");
  updateJob(root, j.id, { status: "needs_review" });
  assert.equal(readQueue(root)[0].status, "needs_review");
  assert.throws(() => updateJob(root, j.id, { status: "nope" }));
});

test("a corrupt queue is reported, not replaced", () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, "data", "autoapply"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "autoapply", "queue.json"), "{oops");
  assert.throws(() => readQueue(root), /unreadable/);
});

test("parsePipeline reads unchecked entries only", () => {
  const text = "- [x] https://a.com/1 | A | Done\n- [ ] https://b.com/2 | Beta | Data Analyst | Remote | posted: 2026-11-10\n";
  assert.deepEqual(parsePipeline(text), [{ url: "https://b.com/2", company: "Beta", title: "Data Analyst", location: "Remote" }]);
});

test("answer bank matches normalized questions and only valid options", () => {
  const root = tmpRoot();
  saveAnswers(root, [{ question: "How did you hear about us? *", value: "Company website" }]);
  const bank = readAnswerBank(root);
  assert.equal(normalizeQuestion("How did you hear about us?"), "how did you hear about us");
  assert.equal(bankAnswer(bank, { label: "How did you hear about us?" }), "Company website");
  assert.equal(bankAnswer(bank, { label: "How did you hear about us?", options: ["LinkedIn", "Company Website"] }), "Company Website");
  assert.equal(bankAnswer(bank, { label: "How did you hear about us?", options: ["LinkedIn"] }), null);
});

test("sensitive questions are detected without false hits on common words", () => {
  for (const l of ["Will you now or in the future require visa sponsorship?", "Desired salary", "Gender", "Are you a protected veteran?", "I agree to the privacy policy", "Are you willing to relocate?"]) {
    assert.ok(isSensitive({ label: l }), l);
  }
  for (const l of ["First name", "Which languages do you speak?", "Describe a project you managed", "LinkedIn profile"]) {
    assert.ok(!isSensitive({ label: l }), l);
  }
});

import { readIdentity, profileAnswer } from "../src/lib/autoapply/profile-answers.mjs";

test("identity fields come from profile.yml, not AI", () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, "config"));
  fs.writeFileSync(path.join(root, "config", "profile.yml"), 'candidate:\n  full_name: "Jane Q Doe"\n  email: "j@x.com"\n  phone: "+1 555"\n  location: "Austin, Texas"\nlocation:\n  country: "United States"\n');
  const id = readIdentity(root);
  assert.equal(profileAnswer({ label: "First Name", type: "text" }, id), "Jane");
  assert.equal(profileAnswer({ label: "Last Name", type: "text" }, id), "Q Doe");
  assert.equal(profileAnswer({ label: "Email", type: "email" }, id), "j@x.com");
  assert.equal(profileAnswer({ label: "Phone", type: "tel" }, id), "+1 555");
  assert.equal(profileAnswer({ label: "Country*", type: "select", options: ["Canada", "United States of America"] }, id), "United States of America");
  assert.equal(profileAnswer({ label: "Please provide Home City", type: "text" }, id), "Austin");
  assert.equal(profileAnswer({ label: "Please provide Home State", type: "select", options: ["Alabama", "Texas"] }, id), "Texas");
  assert.equal(profileAnswer({ label: "LinkedIn Profile", type: "text" }, id), null); // not in profile → left open
  assert.equal(profileAnswer({ label: "Why do you want this job?", type: "textarea" }, id), null);
});

test("sensitive answers only come from what profile.yml states", () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, "config"));
  fs.writeFileSync(path.join(root, "config", "profile.yml"), 'candidate:\n  full_name: "A B"\nlocation:\n  authorized_in: ["United States"]\n  visa_status: "Currently authorized; will require employer-sponsored visa status at a future point"\ncompensation:\n  target_range: "90000-130000"\n  currency: "USD"\n');
  const id = readIdentity(root);
  assert.equal(profileAnswer({ label: "Are you legally authorized to work in the United States?", type: "select", options: ["Yes", "No"] }, id), "Yes");
  assert.equal(profileAnswer({ label: "Will you now or in future require sponsorship for employment visa status?", type: "select", options: ["Yes", "No"] }, id), "Yes");
  assert.equal(profileAnswer({ label: "What is your desired salary range/hourly rate?", type: "text" }, id), "$90,000 - $130,000");
  assert.equal(profileAnswer({ label: "Are you a veteran?", type: "select", options: ["Yes", "No"] }, id), null);
  const bare = tmpRoot();
  fs.mkdirSync(path.join(bare, "config"));
  fs.writeFileSync(path.join(bare, "config", "profile.yml"), 'candidate:\n  full_name: "A B"\n');
  assert.equal(profileAnswer({ label: "Will you require visa sponsorship?", type: "select", options: ["Yes", "No"] }, readIdentity(bare)), null);
});
