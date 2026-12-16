/** planner-json.ts: run the read-only planner CLI on a prompt and parse its JSON (local fork addition). */
import fs from "node:fs";
import path from "node:path";
import { runPlanner } from "@/lib/apply/planner";
import { extractJsonObject } from "@/lib/extract-json-object.mjs";
import { resolveCliOrFallback } from "@/lib/clis";
import { careerOpsRoot } from "@/lib/career-ops";
import { autoapplyDir } from "./store.mjs";

/** The AI CLI could not answer at all (usage limit, auth, crash). Never treat
 *  this as "no answers / no corrections". */
export class AiUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiUnavailableError";
  }
}
export const isAiUnavailable = (e: unknown) => e instanceof Error && e.name === "AiUnavailableError";

export async function runPlannerJson<T = Record<string, unknown>>(prompt: string, fieldCount: number, cliId: string, label: string): Promise<T> {
  const resolved = resolveCliOrFallback(cliId);
  if (!resolved) throw new Error(`CLI '${cliId}' not available for the AI planner`);
  // A silent substitute (e.g. a small local model) wrote unusable output in
  // testing; leave the questions to the candidate instead.
  if (resolved.substitutedFrom) throw new Error(`CLI '${cliId}' not found (would have fallen back to '${resolved.spec.id}'); install it or set CAREER_OPS_CLI`);
  const logFile = path.join(autoapplyDir(careerOpsRoot()), "logs", "planner.log");
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = (m: string) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`);
  log(`=== ${label} · ${fieldCount} fields`);
  const res = await runPlanner({ cliId: resolved.spec.id, spec: resolved.spec, binPath: resolved.binPath, prompt, fieldCount: Math.max(fieldCount, 1), cwd: careerOpsRoot(), t0: Date.now(), log });
  if (res.refused) throw new Error(res.refused);
  log(`exit code=${res.code} signal=${res.signal} · ${res.buf.length} chars`);
  log(`output: ${res.buf.slice(0, 4000).replace(/\s+/g, " ")}`);
  const limit = /hit your .{0,20}limit|usage limit|rate limit|resets \d|credit balance|not logged in|please log in|invalid api key/i.exec(res.buf);
  if (limit || (res.code !== 0 && !/\{/.test(res.buf))) {
    throw new AiUnavailableError(`AI unavailable: ${res.buf.trim().slice(0, 160) || `exit code ${res.code}`}`);
  }
  const { obj, truncated } = extractJsonObject(res.buf);
  log(`parsed ${obj ? Object.keys(obj).length : 0} keys${truncated ? " (truncated)" : ""}`);
  return (obj ?? {}) as T;
}
