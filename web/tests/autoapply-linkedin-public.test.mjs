import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLinkedInJobPage } from "../src/lib/autoapply/linkedin-public.mjs";

const page = (code) => `<html><head><meta property="og:title" content="Acme hiring Data Analyst in Miami, FL | LinkedIn"></head><body>
<h1 class="top-card-layout__title font-sans">Data Analyst</h1>
<a class="topcard__org-name-link topcard__flavor--black-link" href="x">
  Acme Corp
</a><span class="topcard__flavor topcard__flavor--bullet">Miami, FL</span>
${code}
<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-11-14T10:00:00.000Z","hiringOrganization":{"@type":"Organization","name":"Acme Corp"}}</script></body></html>`;

test("off-site apply: the employer's link comes out of the applyUrl code block", () => {
  const r = parseLinkedInJobPage(page('<code id="applyUrl" style="display: none"><!--"https://www.linkedin.com/jobs/view/externalApply/4001?url=https%3A%2F%2Fboards%2Egreenhouse%2Eio%2Facme%2Fjobs%2F123%3Fgh_src%3Dlinkedin&amp;urlHash=abc"--></code>'));
  assert.equal(r.applyUrl, "https://boards.greenhouse.io/acme/jobs/123?gh_src=linkedin");
  assert.equal(r.title, "Data Analyst");
  assert.equal(r.company, "Acme Corp");
  assert.equal(r.location, "Miami, FL");
  assert.equal(r.postedAt, "2026-11-14");
  assert.equal(r.easyApply, false);
});

test("Easy Apply (no off-site link) and the sign-in wall are reported, not guessed", () => {
  const easy = parseLinkedInJobPage(page('<button class="jobs-apply-button">Easy Apply</button>'));
  assert.equal(easy.applyUrl, null);
  assert.equal(easy.easyApply, true);
  const wall = parseLinkedInJobPage('<html><body class="authwall">Join LinkedIn to see this job</body></html>');
  assert.equal(wall.applyUrl, null);
  assert.equal(wall.loginWall, true);
});
