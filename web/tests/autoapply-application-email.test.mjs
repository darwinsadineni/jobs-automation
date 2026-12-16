import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applicationEmail, writeApplicationEmail, applicationEmailNote } from "../src/lib/autoapply/application-email.mjs";
import { readIdentity } from "../src/lib/autoapply/profile-answers.mjs";

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "co-appemail-"));
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(path.join(root, "data", "autoapply"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "profile.yml"), 'candidate:\n  full_name: "Ada Lovelace"\n  email: "resume@example.com"\n');
  return root;
}
const put = (root, name, obj) => fs.writeFileSync(path.join(root, "data", "autoapply", name), JSON.stringify(obj));

test("falls back to the resume email when nothing else is set", () => {
  const root = tmpRoot();
  assert.deepEqual(applicationEmail(root, "resume@example.com"), { email: "resume@example.com", source: "profile" });
  const id = readIdentity(root);
  assert.equal(id.email, "resume@example.com");
  assert.equal(id.resume_email, "resume@example.com");
});

test("order: set on the Email tab > signed-in mailbox > IMAP > resume", () => {
  const root = tmpRoot();
  put(root, "email.json", { email: "imap@example.com", host: "imap.example.com" });
  assert.equal(applicationEmail(root, "resume@example.com").source, "imap");
  put(root, "mail-browser.json", { provider: "gmail", email: "jobs@gmail.com" });
  assert.deepEqual(applicationEmail(root, "resume@example.com"), { email: "jobs@gmail.com", source: "mailbox" });
  writeApplicationEmail(root, "chosen@example.com");
  assert.deepEqual(applicationEmail(root, "resume@example.com"), { email: "chosen@example.com", source: "set" });
  // Forms get the application email; the resume email is kept separately.
  const id = readIdentity(root);
  assert.equal(id.email, "chosen@example.com");
  assert.equal(id.resume_email, "resume@example.com");
  writeApplicationEmail(root, null);
  assert.equal(applicationEmail(root, "resume@example.com").source, "mailbox");
  assert.throws(() => writeApplicationEmail(root, "not-an-email"));
});

test("the AI note names both addresses only when they differ", () => {
  assert.match(applicationEmailNote("jobs@gmail.com", "resume@example.com"), /jobs@gmail\.com.*NOT resume@example\.com/);
  assert.doesNotMatch(applicationEmailNote("same@x.com", "same@x.com"), /NOT/);
  assert.equal(applicationEmailNote("", "resume@example.com"), "");
});
