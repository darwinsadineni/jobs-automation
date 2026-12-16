/**
 * resume-skills.mjs: the skills a resume lists (local fork addition).
 *
 * Reads the resume's own "Skills" / "Technical Skills" section, e.g.
 *
 *   SKILLS
 *   Languages: Python, R, Java
 *   Tools: Alteryx, dbt, Excel | Jira
 *   EDUCATION
 *
 * and returns ["Python", "R", "Java", "Alteryx", "dbt", "Excel", "Jira"].
 * Used for the tracker record of each application. No AI, no guessing:
 * a resume without a skills heading gives an empty list.
 */

const HEADING = /^\s*(?:technical\s+|core\s+|key\s+)?(?:skills|skill\s*set|competencies|technologies)(?:\s*(?:&|and)\s*\w+)?\s*:?\s*$/i;

/** A short line in capitals (EDUCATION, WORK EXPERIENCE) starts the next section. */
function isSectionHeading(line) {
  const t = line.trim();
  return t.length > 2 && t.length < 40 && /[A-Z]/.test(t) && t === t.toUpperCase() && !/[,:]/.test(t);
}

export function resumeSkillList(text) {
  const lines = String(text || "").split(/\r?\n/);
  const start = lines.findIndex((l) => HEADING.test(l));
  if (start < 0) return [];
  const out = [];
  const seen = new Set();
  for (const raw of lines.slice(start + 1)) {
    if (!raw.trim()) continue;
    if (isSectionHeading(raw) || HEADING.test(raw)) break;
    // "Languages: Python, R" → drop the category label.
    const body = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
    for (const part of body.split(/[,;|•·]/)) {
      const s = part.replace(/^[\s\-–*]+|[\s.]+$/g, "").trim();
      if (!s || s.length > 50) continue;
      const k = s.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s);
    }
    if (out.length >= 120) break;
  }
  return out;
}

/** Common tools a data / analytics / engineering posting asks for. */
export const COMMON_SKILLS = [
  "SQL", "Python", "R", "SAS", "SPSS", "Java", "Scala", "Excel", "Google Sheets", "Tableau", "Power BI", "Looker", "dbt",
  "Spark", "Hadoop", "Kafka", "Airflow", "Snowflake", "BigQuery", "Redshift", "Databricks", "AWS", "GCP", "Azure",
  "Pandas", "NumPy", "scikit-learn", "TensorFlow", "PyTorch", "Git", "Docker", "Kubernetes", "ETL", "A/B testing",
  "Statistics", "Machine Learning", "Deep Learning", "NLP", "Data Visualization", "Data Modeling", "Experimentation",
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Which of `vocab` the text mentions (whole words; 1-2 letter names like "R"
 * must match case). Fallback when the JD has no recognizable requirements list.
 */
export function skillsInText(text, vocab) {
  const t = String(text || "");
  const out = [];
  const seen = new Set();
  for (const raw of vocab) {
    const s = String(raw || "").trim();
    const k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    const re = new RegExp(`(^|[^A-Za-z0-9+#])${esc(s)}(?=$|[^A-Za-z0-9+#])`, s.length <= 2 ? "" : "i");
    if (re.test(t)) {
      seen.add(k);
      out.push(s);
    }
  }
  return out;
}
