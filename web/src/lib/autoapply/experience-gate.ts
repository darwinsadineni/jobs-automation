/**
 * experience-gate.ts: skip jobs that ask for more years of experience than the
 * candidate's limit (setting `maxYears`, default 7) (local fork addition).
 * Reads the years from the posting's JD with the root jd-years.mjs.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { runCore } from "./core-scripts";
import { readMatch } from "./matcher";
import { yearsGate } from "./experience-gate.mjs";

type Req = Parameters<typeof yearsGate>[0];

async function parser(): Promise<(jd: string) => Req> {
  const file = path.join(resolveCodeRoot(process.cwd(), process.env), "jd-years.mjs");
  const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as { parseYearsRequirement: (jd: string) => Req };
  return mod.parseYearsRequirement;
}

/** The reason to skip this job (too many years required), or null to go ahead. */
export async function experienceGate(job: { id: string; url: string }, maxYears: number): Promise<string | null> {
  if (!(maxYears > 0)) return null; // 0 turns the limit off
  try {
    let jd = readMatch(job.id)?.jd || "";
    if (jd.length < 400) {
      try {
        const fetched = runCore("fetch-jd", [job.url], 30_000);
        if (fetched.trim().length > jd.length) jd = fetched;
      } catch {
        /* no JD text: nothing to judge */
      }
    }
    if (jd.length < 200) return null;
    return yearsGate((await parser())(jd), maxYears);
  } catch {
    return null; // never block an application because the years could not be read
  }
}
