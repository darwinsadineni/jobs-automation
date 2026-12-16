#!/usr/bin/env node
// pipeline-add.mjs: append offers (JSON array on stdin) to data/pipeline.md
// through scan.mjs's locked writer (local fork addition; used by the LinkedIn
// alerts import). Prints {"added": n}.
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCodeRoot } from "../src/lib/core/code-root.mjs";

const codeRoot = resolveCodeRoot(process.cwd(), process.env);
const { appendToPipeline } = await import(pathToFileURL(path.join(codeRoot, "scan.mjs")).href);
const offers = JSON.parse(readFileSync(0, "utf8") || "[]");
await appendToPipeline(Array.isArray(offers) ? offers : []);
process.stdout.write(`${JSON.stringify({ added: Array.isArray(offers) ? offers.length : 0 })}\n`);
