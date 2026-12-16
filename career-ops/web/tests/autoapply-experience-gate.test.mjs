import { test } from "node:test";
import assert from "node:assert/strict";
import { yearsGate } from "../src/lib/autoapply/experience-gate.mjs";

const parse = async (jd) => (await import("../../jd-years.mjs")).parseYearsRequirement(jd);

test("skips a posting that requires more than the limit, with the reason", async () => {
  const req = await parse("Requirements:\n- 10+ years of experience in data analytics\n- Strong SQL");
  const msg = yearsGate(req, 7);
  assert.match(msg, /asks for 10\+ years/);
  assert.match(msg, /limit of 7/);
});

test("applies when the requirement is at or under the limit", async () => {
  assert.equal(yearsGate(await parse("Requirements:\n- 7+ years of experience in analytics"), 7), null);
  assert.equal(yearsGate(await parse("Requirements:\n- 3-5 years of experience with SQL and Python"), 7), null);
});

test("applies when no overall requirement is stated, or the years are preferred only", async () => {
  assert.equal(yearsGate(await parse("We love SQL. Join a friendly team."), 7), null);
  assert.equal(yearsGate(await parse("Preferred: 12 years of experience is a plus.\nRequired: SQL"), 7), null);
  assert.equal(yearsGate(null, 7), null);
});

test("a range uses its lowest figure", async () => {
  assert.equal(yearsGate(await parse("Requirements:\n- 6-10 years of experience in analytics"), 7), null);
  assert.ok(yearsGate(await parse("Requirements:\n- 8-12 years of experience in analytics"), 7));
});
