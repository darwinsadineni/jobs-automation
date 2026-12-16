import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanActions, requiredEmpty, requiredFilesEmpty, signature, formatFields, FORBIDDEN, SUBMIT_LIKE } from "../src/lib/autoapply/agent-util.mjs";

test("cleanActions keeps good actions and drops bad ones", () => {
  const r = cleanActions({
    note: "page 1",
    actions: [
      { do: "fill", id: "0-1", value: "Jane" },
      { do: "fill", id: "bad", value: "x" },
      { do: "fill", id: "0-2" },
      { do: "dance", id: "0-3" },
      { do: "check", id: "0-4", on: false },
      { do: "select", id: "0-5", value: 42 },
      { do: "upload", id: "0-6", what: "cover_letter", text: "Dear team" },
      { do: "password", id: "0-7", mode: "saved" },
      { do: "click", id: "0-8" },
    ],
  });
  assert.deepEqual(r.actions.map((a) => a.do), ["fill", "check", "select", "upload", "password", "click"]);
  assert.equal(r.actions[1].on, false);
  assert.equal(r.actions[2].value, "42");
  assert.equal(r.actions[4].mode, "saved");
  assert.equal(r.dropped.length, 3);
});

test("cleanActions stops after a terminal action and caps the list", () => {
  const r = cleanActions({ actions: [{ do: "fill", id: "0-1", value: "a" }, { do: "submit", id: "0-9" }, { do: "fill", id: "0-2", value: "b" }] });
  assert.deepEqual(r.actions.map((a) => a.do), ["fill", "submit"]);
  const many = cleanActions({ actions: Array.from({ length: 80 }, (_, i) => ({ do: "wait", seconds: 99 + i })) });
  assert.equal(many.actions.length, 30);
  assert.equal(many.actions[0].seconds, 10);
  assert.deepEqual(cleanActions(null).actions, []);
});

test("need_you / fail carry their reason", () => {
  assert.equal(cleanActions({ actions: [{ do: "need_you", question: "May we text you?" }] }).actions[0].question, "May we text you?");
  assert.match(cleanActions({ actions: [{ do: "fail" }] }).actions[0].reason, /could not continue/);
});

test("requiredEmpty lists empty required fields, not optional or filled ones", () => {
  const f = [
    { id: "0-1", type: "text", label: "First name", required: true, value: "Jane" },
    { id: "0-2", type: "text", label: "Phone", required: true, value: "" },
    { id: "0-3", type: "select", label: "Country", required: true, value: "Select..." },
    { id: "0-4", type: "text", label: "Nickname", required: false, value: "" },
    { id: "0-5", type: "file", label: "Resume", required: true, hasFile: false },
    { id: "0-6", type: "email", label: "Email", required: true, value: "a@b.co", disabled: false },
  ];
  assert.deepEqual(requiredEmpty(f), ["Phone", "Country"]);
  assert.deepEqual(requiredFilesEmpty(f), ["Resume"]);
});

test("signature changes when a value or an error changes", () => {
  const a = { url: "u", errors: [], fields: [{ label: "A", value: "" }], text: "t" };
  assert.equal(signature(a), signature({ ...a }));
  assert.notEqual(signature(a), signature({ ...a, fields: [{ label: "A", value: "x" }] }));
  assert.notEqual(signature(a), signature({ ...a, errors: ["Required"] }));
});

test("the forbidden and submit patterns", () => {
  for (const t of ["Withdraw application", "Sign out", "Apply with LinkedIn", "Save this job", "Accept all cookies", "Join our talent community"]) assert.ok(FORBIDDEN.test(t), t);
  for (const t of ["Next", "Continue", "Upload resume", "Reject all"]) assert.ok(!FORBIDDEN.test(t), t);
  for (const t of ["Submit", "Submit application", "Send Application", "Complete application", "Submit & Apply"]) assert.ok(SUBMIT_LIKE.test(t), t);
  for (const t of ["Next", "Apply", "Apply now", "Save and continue"]) assert.ok(!SUBMIT_LIKE.test(t), t);
});

test("formatFields shows label, state, group and options", () => {
  const s = formatFields([
    { id: "0-1", type: "radio", label: "Yes", group: "Are you authorized?", checked: true, required: true },
    { id: "0-2", type: "select", label: "Country", value: "US", options: ["US", "CA"], required: false },
    { id: "0-3", type: "file", label: "Resume", hasFile: false, required: true },
  ]);
  assert.match(s, /\[0-1\] radio in group "Are you authorized\?" "Yes" \(required\) \[checked\]/);
  assert.match(s, /options: US \| CA/);
  assert.match(s, /\[empty\]/);
});
