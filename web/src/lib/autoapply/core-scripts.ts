import { execFileSync } from "node:child_process";
import { rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";

/** Run a core career-ops script by name (no extension) from the code checkout,
 *  the way the CLI does; scripts find the data root themselves. */
export function runCore(script: string, args: string[] = [], timeout = 60_000): string {
  return execFileSync(process.execPath, [rootScript(script), ...args], {
    cwd: resolveCodeRoot(process.cwd(), process.env),
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
}
