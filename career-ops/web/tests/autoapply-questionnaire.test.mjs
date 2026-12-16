import { test } from "node:test";
import assert from "node:assert/strict";
import { questionFor, questionnaireAnswer, pickOption, QUESTIONS } from "../src/lib/autoapply/questionnaire.mjs";

// Real labels seen on forms → the questionnaire key they must map to.
const CASES = [
  ["Please provide Home Street Address", "street"],
  ["Please provide Home Zip Code", "zip"],
  ["Please provide Home State", "state"],
  ["Location (City)*", "current_location"],
  ["Where are you currently located? (city, state)", "current_location"],
  ["Are you legally authorized to work in the United States?", "authorized_us"],
  ["Do you have the right to work in the country you are applying to? *", "authorized_us"],
  ["Are you currently authorized to work in the U.S. on a full-time basis?", "authorized_us"],
  ["Will you now or in future require sponsorship for employment visa status (e.g., H-1B status)?", "sponsorship"],
  ["Do you now or will you in the future require sponsorship to work in the United States?", "sponsorship"],
  ["Please indicate whether you are a “U.S. person”. U.S. person is defined as a (i) U.S. citizen", "us_person"],
  ["Some positions with DLH require government security clearances. You may be required to provide proof of U.S. citizenship. Are you able to provide proof of U.S. citizenship?", "us_citizen"],
  ["Obtaining a Public Trust clearance is a requirement for this position. Are you able to meet this requirement?", "clearance_willing"],
  ["What is your desired salary range/hourly rate?", "salary"],
  ["What are your salary expectations for this role?", "salary"],
  ["Are you comfortable interviewing for the salary outlined in the job description ?", "salary_ok_posted"],
  ["Are you able to start within 14 days?", "start_date"],
  ["Are you open to working 3 days from one of our office hubs in NYC, NJ, CA, WA?*", "onsite_ok"],
  ["Are you at least 18 years of age or older?", "age18"],
  ["Are you currently working under a non-compete agreement?", "noncompete"],
  ["Have you ever been employed with DLH or any of its entities", "former_employee"],
  ["Are you now or have you ever been employed by CoreWeave?*", "former_employee"],
  ["Are you a former CoreWeave employee?*", "former_employee"],
  ["Do you have any relatives that work for DLH or any of its subsidiaries", "relatives"],
  ["Are you currently or have you within the past 2 years been employed with the federal government", "gov_employee"],
  ["If you provided a phone number, do you consent to receive follow-up communication via text message", "sms_consent"],
  ["If requested, would you be able to provide documentation reflecting the education and employment", "background_check"],
  ["How did you hear about this job?", "how_heard"],
  ["Current Company", "current_company"],
  ["Gender", "gender"],
  ["Beyond the binary | We understand that gender expression and identity", "gender"],
  ["Would you describe yourself as transgender?*", "transgender"],
  ["Love is love | What is your sexual orientation?*", "orientation"],
  ["Ethnicity and race | Race is a social construct and no group is a monolith.", "race"],
  ["Are you Hispanic/Latino?", "hispanic"],
  ["Are you a veteran?", "veteran"],
  ["Veteran status | Are you a veteran?*", "veteran"],
  ["Are you a spouse or domestic partner to a veteran?*", "military_spouse"],
  ["Are you a military spouse?", "military_spouse"],
  ["Voluntary self-identification of disability | Please select*", "disability"],
  ["Why are you looking for a new position at this time?", "why_looking"],
];

test("real form labels map to the right questionnaire question", () => {
  for (const [label, key] of CASES) assert.equal(questionFor(label)?.key ?? null, key, label);
});

test("non-questionnaire labels map to nothing", () => {
  for (const l of ["First Name", "Resume/CV", "Why do you want to work at Acme?", "Describe a SQL project", "Do you have 2 years of strong demonstrated experience working with R and SAS?"]) {
    assert.equal(questionFor(l), null, l);
  }
});

test("answers are mapped onto each form's own option wording", () => {
  const vet = QUESTIONS.find((q) => q.key === "veteran");
  assert.equal(pickOption(["I identify as one or more of the classifications of protected veteran", "I am not a protected veteran", "I don't wish to answer"], "No", vet), "I am not a protected veteran");
  const dis = QUESTIONS.find((q) => q.key === "disability");
  assert.equal(pickOption(["Yes, I have a disability (or previously had a disability)", "No, I do not have a disability and have not had one in the past", "I do not want to answer"], "No", dis), "No, I do not have a disability and have not had one in the past");
  assert.equal(pickOption(["Yes", "No"], "No"), "No");
  assert.equal(pickOption(["Asian (Not Hispanic or Latino)", "White (Not Hispanic or Latino)"], "Asian"), "Asian (Not Hispanic or Latino)");
  assert.equal(pickOption(["Male", "Female", "I don't wish to answer"], "Decline to answer"), "I don't wish to answer");
  assert.equal(pickOption(["Male", "Female"], "Non-binary"), null);
});

test("questionnaireAnswer fills text, selects and leaves gaps", () => {
  const a = { zip: "90210", sponsorship: "Yes", veteran: "No" };
  assert.deepEqual(questionnaireAnswer({ label: "Zip Code", type: "text" }, a), { value: "90210", key: "zip" });
  assert.deepEqual(questionnaireAnswer({ label: "Will you require sponsorship?", type: "select", options: ["Yes", "No"] }, a), { value: "Yes", key: "sponsorship" });
  assert.equal(questionnaireAnswer({ label: "Gender", type: "select", options: ["Male", "Female"] }, a), null);
});

test("how-did-you-hear falls back through honest equivalents to Other", () => {
  const q = QUESTIONS.find((x) => x.key === "how_heard");
  assert.equal(pickOption(["LinkedIn", "Fora Website", "Friend"], "Company website", q), "Fora Website");
  assert.equal(pickOption(["LinkedIn", "Indeed", "Referral"], "Company website", q), "Indeed");
  assert.equal(pickOption(["Podcast", "Instagram", "Other"], "Company website", q), "Other");
  assert.equal(pickOption(["Podcast", "Instagram"], "Company website", q), null);
});

test("general questions added for unattended submit map to the right keys", async () => {
  const { questionFor } = await import("../src/lib/autoapply/questionnaire.mjs");
  const cases = {
    "Will you now or in the future require sponsorship for work authorization?": "sponsorship",
    "Are you legally authorized to work in the United States?": "authorized_us",
    "If you're not currently based within commuting distance of NYC, please share your anticipated timeline and plans for relocating": "relocation_plans",
    "Do you authorize itD to represent you for this specific role with our client?": "agency_authorize",
    "Please review and acknowledge Roblox's Job Applicant Privacy Notice": "acknowledge",
    "Are you willing to travel up to 25%?": "travel_ok",
    "What is your notice period?": "notice_period",
  };
  for (const [label, key] of Object.entries(cases)) assert.equal(questionFor(label)?.key, key, label);
});

test("a yes/no answer never fills a free-text box", async () => {
  const { questionnaireAnswer } = await import("../src/lib/autoapply/questionnaire.mjs");
  assert.equal(questionnaireAnswer({ label: "Are you willing to relocate? Tell us more", type: "textarea" }, { relocate: "Yes" }), null);
});

test("veteran No = 'I am not a veteran', never 'I identify as a veteran, just not a protected veteran'", async () => {
  const { pickOption, QUESTIONS, questionnaireText } = await import("../src/lib/autoapply/questionnaire.mjs");
  const q = QUESTIONS.find((x) => x.key === "veteran");
  const wd = ["I identify as a veteran, just not a protected veteran", "I am not a veteran", "I identify as one or more of the classifications of protected veteran", "I do not wish to self-identify"];
  assert.equal(pickOption(wd, "No", q), "I am not a veteran");
  assert.equal(pickOption(["I identify as one or more of the classifications of protected veteran", "I am not a protected veteran", "I do not wish to answer"], "No", q), "I am not a protected veteran");
  assert.equal(pickOption(["Yes", "No", "Decline"], "No", q), "No");
  assert.equal(pickOption(["I identify as a veteran, just not a protected veteran", "I identify as one or more of the classifications of protected veteran"], "No", q), null);
  assert.match(questionnaireText({ veteran: "No" }), /I am not a veteran/);
});
