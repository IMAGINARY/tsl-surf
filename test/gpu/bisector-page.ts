/**
 * Browser side of the GPU bisector-Fn tests: for each case in
 * bisector-cases.mjs, build the production bisector (makeBisector, a TSL
 * Fn), call it on a bracket of a simple f(t), run it in a compute dispatch,
 * and read the refined root back. Results land on window.__bisectorResults;
 * status on document.documentElement.dataset.status, same hook convention
 * as the app (AGENTS.md verification workflow).
 *
 * Unlike page.ts (which exercises the bisector through the whole
 * intersector), this page tests makeBisector in ISOLATION: the Fn wrapper,
 * its function-local state, and the maxIterations contract (0 = initial
 * midpoint, no iterations) — the regression surface of the Fn refactor.
 */
import { WebGPURenderer, StorageBufferAttribute } from "three/webgpu";
import { Fn, float, instanceIndex, storage, uniform } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { makeBisector } from "../../src/rt/intersect/refine";
import { BISECTOR_CASES } from "./bisector-cases.mjs";

declare global {
  interface Window {
    __bisectorResults?: Record<string, number>;
  }
}

type TSLNode = Node<"float">;

async function main() {
  const renderer = new WebGPURenderer();
  await renderer.init();

  const results: NonNullable<Window["__bisectorResults"]> = {};

  for (const c of BISECTOR_CASES) {
    // Per-case knobs as uniforms so one compute node serves the case; a/b
    // and tolerance are value-level, maxIterations is structural (baked).
    const a = uniform(c.a);
    const b = uniform(c.b);
    const tolerance = uniform(c.tolerance);
    // f as a Fn — matches how the intersector passes evalF-based closures.
    const f = Fn(([t]: [TSLNode]): TSLNode => c.f(t));
    const bisect = makeBisector(f, tolerance, c.maxIterations);

    const out = new Float32Array(1);
    const outAttr = new StorageBufferAttribute(out, 1);
    const outBuf = storage(outAttr, "float", 1);

    const computeNode = Fn(() => {
      const t = bisect(a, b);
      outBuf.element(instanceIndex).assign(t);
    })().compute(1);

    await renderer.computeAsync(computeNode);
    const buf = await renderer.getArrayBufferAsync(outAttr);
    results[c.name] = new Float32Array(buf)[0];
  }

  window.__bisectorResults = results;
  document.documentElement.dataset.status = "rendered";
}

main().catch((err) => {
  console.error(err);
  document.documentElement.dataset.status = `error: ${err?.message ?? err}`;
});
