import test from "node:test";
import assert from "node:assert/strict";
import { resumeSkillList } from "../src/lib/autoapply/resume-skills.mjs";

test("reads the Skills section, drops category labels, stops at the next heading", () => {
  const text = "SUMMARY\nAnalyst.\n\nSKILLS\n\nLanguages: Python, R, Java\nTools: Alteryx, dbt, Excel | Jira\nVisualization: Tableau, Power BI, Excel.\n\nEDUCATION\nMaster's in Data Science";
  assert.deepEqual(resumeSkillList(text), ["Python", "R", "Java", "Alteryx", "dbt", "Excel", "Jira", "Tableau", "Power BI"]);
});

test("Technical Skills heading and bullet lists", () => {
  assert.deepEqual(resumeSkillList("Technical Skills:\n• SQL • Spark\n- Airflow\nEXPERIENCE\nAcme"), ["SQL", "Spark", "Airflow"]);
});

test("no skills section gives an empty list", () => {
  assert.deepEqual(resumeSkillList("EXPERIENCE\nDid things with Python"), []);
  assert.deepEqual(resumeSkillList(""), []);
});

test("skillsInText finds whole-word skills; short names match case", async () => {
  const { skillsInText } = await import("../src/lib/autoapply/resume-skills.mjs");
  const jd = "Excellent SQL and advanced google sheets skills; experience with Python is preferred. Our team in Rome uses R and SAS.";
  assert.deepEqual(skillsInText(jd, ["SQL", "Google Sheets", "Python", "R", "SAS", "Spark", "Excel"]), ["SQL", "Google Sheets", "Python", "R", "SAS"]);
  assert.deepEqual(skillsInText("our responsibilities", ["R"]), []);
});
