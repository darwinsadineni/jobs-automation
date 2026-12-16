# Auto-Apply: Build Plan

Batch-apply to scanned jobs on top of career-ops: pick the best of your resumes for each job, fill every application, show you a review page, and submit only when you click **Confirm** on that application.

Status (2026-11-11): **Phases 1–4 built**:
- Phase 1, resume picker: tested on 2 real resumes.
- Phase 2, batch filler: filled one real Greenhouse form end to end.
- Phase 3, review page at `/autoapply`.
- Phase 4, submit on Confirm: code complete, **not yet run against a live form**.

**Phase 5 (Workday) is not started.** Decisions: Workday included, no pre-filtering, review UI inside `career-ops/web/`, fork accepted.

Where things live:
- `autoapply/` (picker, resume indexer, txt→pdf)
- `career-ops/web/src/lib/autoapply/` (store, profile answers, draft, submit)
- `career-ops/web/src/app/api/autoapply/`
- `career-ops/web/src/app/autoapply/`
- state in `career-ops/data/autoapply/`

Local changes to existing career-ops files:
- `web/src/lib/nav-items.ts` (nav entry)
- `web/src/lib/clis.ts` (finds the VS Code-bundled `claude`)
- `web/AGENTS.md` (fork note)
- `portals.yml` (+ "Data Scientist")
- `config/profile.yml` (phone, LinkedIn, GitHub, city filled from cv.md)

---

## How it works

```
scan ──► queue ──► pick resume ──► DRAFT FILL ──► review page ──► you answer + Confirm ──► FINAL FILL + SUBMIT ──► tracker: Applied
                                   (browser closes,                (new questions,
                                    draft saved to disk)            per-job card)
```

**Two passes, not one live browser per job.** Keeping 50 browser windows open while you review is not workable: memory use, and session timeouts on the ATS side. So:

- **Draft pass:** opens the form, reads every field, plans answers, fills the form to verify the answers land, takes a screenshot, saves everything to disk, then closes the browser.
- **Submit pass**, after your Confirm: reopens the form, refills it from the saved draft plus your new answers, re-checks every required field, clicks Submit, and confirms the "thank you" page.

---

## What we reuse from career-ops `web/`

| Existing piece | File | Used for |
|---|---|---|
| Form reader (fields, labels, required, options) | `web/src/lib/apply/extract.ts` | Both passes |
| Browser session open, filling, CV attach | `web/src/lib/apply/session.ts` (`openSession`, `fillSession`) | Both passes |
| Answer planner (your CLI maps profile to answers) | `web/src/lib/apply/planner.ts` | Draft pass |
| CAPTCHA, multi-step and validation detection | `web/src/lib/apply/diagnose.ts` | Both passes; flags on the review card |
| Greenhouse schema reader | `web/src/lib/apply/greenhouse.ts` | Draft pass |
| Mark Applied + follow-ups | root `set-status.mjs`, `followup-seed.mjs` | After submit |
| Scanner + liveness | root `scan.mjs`, `check-liveness.mjs` | Queue |

---

## Phase 1: Resume library + picker

- `Jobs Automation/resumes/`: your files (`.docx` / `.pdf`), named by target role.
- `autoapply/resume-index.mjs`: extracts the text of each resume (docx through its zip XML, pdf through `pdftotext` or pdfjs), caches it in `autoapply/data/resume-index.json`, and re-indexes when a file changes.
- `autoapply/pick-resume.mjs`: scores each resume against the job description and returns the best one plus a one-line reason ("Data Analyst resume: SQL, Tableau, forecasting matched").
  - Deterministic keyword overlap using the JD keywords from root `keyword-match.mjs`, with the title matched more heavily.
  - No AI cost and no rating shown to you. AI tie-break only when the top two are within 5%.
- **Done when:** `node autoapply/pick-resume.mjs <jd-file>` prints the chosen file for 5 sample JDs, and you agree with the picks.

## Phase 2: Batch draft filler (Greenhouse / Lever / Ashby)

- `autoapply/queue.mjs`: reads pending URLs from `career-ops/data/pipeline.md`, runs liveness, and writes `autoapply/data/queue.json`.
  - Statuses: `pending → drafting → needs_review → confirmed → submitting → submitted | failed | needs_you`.
- `autoapply/answer-bank.json`: answers you've given before, keyed by normalized question text. Examples: "Will you require sponsorship?", "How did you hear about us?", "Salary expectation". Seeded from `config/profile.yml`.
- Draft worker (`web/src/lib/autoapply/draft.ts`, calling the existing session functions):
  1. open form
  2. extract fields
  3. answer from the answer bank, profile and chosen resume, with the planner for free text
  4. fill
  5. verify
  6. screenshot
  7. save `autoapply/data/drafts/{id}.json`
- Unanswerable fields become **open questions** on the draft. Legal, sponsorship, salary, EEO and consent fields with no answer-bank entry always become open questions and are never guessed.
- Runs one job at a time, headless, with a 20–40 s randomized gap between jobs to avoid rate limits.
- **Done when:** 10 real Greenhouse, Lever and Ashby postings produce drafts with screenshots and correct open-question lists.

## Phase 3: Review page in `web/`

- New route `web/src/app/autoapply/page.tsx` plus API routes under `web/src/app/api/autoapply/`.
- One card per job:
  - company, role, ATS, chosen resume (switchable dropdown), screenshot;
  - filled fields (editable);
  - **New questions** section with one input per open question, and a "save to answer bank" toggle that defaults on;
  - flags: CAPTCHA, multi-step, Workday account needed;
  - buttons: **Confirm & Submit**, **Skip**, **Open in browser** (manual fallback).
- A top bar shows counts per status and a **Confirm all ready** button for cards with zero open questions. It asks for a second confirmation showing the count.
- **Done when:** you can review, answer and confirm drafts from Phase 2 in the UI.

## Phase 4: Submit on confirm

- `web/src/lib/autoapply/submit.ts`: reopen, refill, run the Step 7b required-field sweep, click the submit control, then wait for the success page.
  - Success means: URL change + "thank you / application received" text, or the ATS's success element.
  - Anything else marks the job `failed`, saves a screenshot, and never retries the submit automatically, to avoid double-applying.
- **The fork:** `submit-guard.mjs` stays untouched for the existing Apply page. Submitting lives only in the new `autoapply/submit.ts`, and only runs from a Confirm click carrying that draft's id. `web/AGENTS.md` rule 3 gets a local note explaining the exception.
- After success:
  1. `set-status.mjs` marks it Applied (a tracker row is created first through a tracker TSV + `merge-tracker.mjs` if none exists)
  2. `followup-seed.mjs` schedules follow-ups
  3. answers are saved into the job's report or `autoapply/data/submitted/{id}.json`
- Duplicate guard: before submitting, check `precheck-duplicate.mjs` and the queue for the same company + role. If it's a probable duplicate, require a second confirm.
- **Done when:** 3 live Greenhouse, Lever or Ashby applications are submitted from the review page, end to end, and land as Applied in the tracker.

## Phase 5: Workday

- Remove Workday from `unsupported-ats.mjs` for the autoapply path only.
- **Account:** one email (yours) + one password stored in the macOS Keychain (`security add-generic-password -s career-ops-workday`). It's read at runtime and never written to any file or log.
- **Flow per employer tenant:**
  1. try Sign In; on failure, Create Account
  2. pause the card as "Verify your email" until you click the link (the card polls sign-in)
  3. "Autofill with Resume" (upload the chosen resume)
  4. walk My Information → My Experience → Application Questions → Voluntary Disclosures → Self Identify → Review, using Workday's `data-automation-id` attributes
- Experience entries are checked against the resume (Workday's resume parser often mangles dates and titles), and each one gets its required Role Description.
- Pauses at Review; Confirm submits.
- **Done when:** 3 Workday tenants (for example Valmont) reach Review with all required fields filled.

---

## Risks / known limits

- **CAPTCHA** (Lever hCaptcha, some Workday tenants): the card shows "needs you"; open it in the browser and finish by hand.
- **Ashby** may reject automated submissions server-side. Those get marked failed with the screenshot, and you finish them by hand.
- **No filtering means many weak-fit applications.** Response rates drop, and Workday keeps your history across employers. You can add a filter later in `queue.mjs` without changing anything else.
- **The fork:** after any `node update-system.mjs apply`, re-run `npm test` in `web/`, and re-apply the small `unsupported-ats.mjs` and `AGENTS.md` changes if they were overwritten. The new files under `autoapply/` and `web/src/lib/autoapply/` are not touched by updates unless upstream adds files with the same names.
- **Sponsorship:** your profile says you'll need sponsorship in the future. The answer bank will answer "Yes" truthfully, and many forms auto-reject on it. That's expected, not a bug.

## What you need to do

1. Put your resumes in `Jobs Automation/resumes/` as `.docx` or `.pdf`, not `.txt`.
2. Run `nvm alias default 22` (career-ops needs Node 22).
3. Before Phase 5: decide the Workday password and add it to the Keychain yourself. I'll give you the one-line command.
