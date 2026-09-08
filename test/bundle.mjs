/**
 * Bundles the pure-logic test entry (test/algorithm.test.mjs, which imports
 * the TypeScript sources directly) into a single node-runnable ESM file using
 * the rolldown copy bundled with vite — no separate esbuild devDependency.
 *
 * Usage: node test/bundle.mjs   (npm test)
 */
import { build } from "rolldown";

await build({
  input: "test/algorithm.test.mjs",
  platform: "node",
  logLevel: "warn",
  output: {
    file: "node_modules/.cache/algo-test.mjs",
    format: "esm",
  },
});
