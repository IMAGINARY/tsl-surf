/**
 * Convert one jSurfer `.jsurf` document (read from stdin) into the tsl-surf
 * BasicRenderer JSON save format (written to stdout). Conversion errors and
 * warnings go to stderr; the exit code is non-zero on error.
 *
 * Run with tsx (`npm run jsurf-to-json`), which resolves the app's TypeScript
 * sources and their extensionless imports that Node's ESM loader cannot:
 *   cat example.jsurf | npm run --silent jsurf-to-json > example.json
 */
import { readFileSync } from "node:fs";
import { jsurfToWireState } from "../src/basic/jsurf.ts";

const input = readFileSync(0, "utf8");
const result = jsurfToWireState(input);

if (!result.ok) {
  for (const issue of result.errors)
    console.error(`error: ${issue.where}: ${issue.message}`);
  process.exit(1);
}

for (const issue of result.warnings)
  console.error(`warning: ${issue.where}: ${issue.message}`);

process.stdout.write(`${JSON.stringify(result.state, null, 2)}\n`);
