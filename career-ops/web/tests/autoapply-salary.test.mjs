import { test } from "node:test";
import assert from "node:assert/strict";
import { findSalary } from "../src/lib/autoapply/salary-find.mjs";

test("finds the stated pay range and ignores other dollar amounts", () => {
  assert.equal(findSalary("The base salary range for this role is $120,000 - $150,000 USD per year."), "$120,000 - $150,000/year");
  assert.equal(findSalary("Compensation $120K–$150K"), "$120K - $150K");
  assert.equal(findSalary("Hourly rate: $28.50 - $35.00 per hour"), "$28.50 - $35.00/hour");
  assert.equal(findSalary("Pay: $45/hr"), "$45/hr");
  assert.equal(findSalary("We offer 401k matching and a $2,000 learning budget"), "");
  assert.equal(findSalary(""), "");
});
