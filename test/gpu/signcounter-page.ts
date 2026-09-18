/**
 * Browser side of the GPU sign-counter-Fn tests: for each case in
 * signcounter-cases.mjs, build the production sign counter (makeSignCounter,
 * a TSL Fn), call it on the interval [a,b] of a scalar f(t), run it in a
 * compute dispatch, and read the sign-change count back. Results land on
 * window.__signCounterResults; status on
 * document.documentElement.dataset.status, same hook convention as the app
 * (AGENTS.md verification workflow).
 *
 * Unlike page.ts (which exercises the sign counter through the whole
 * intersector), this page tests makeSignCounter in ISOLATION: the Fn
 * wrapper, the node sampling + B-matrix multiply + sign-count chain, and
 * the per-node-family exactness — the regression surface of the Fn
 * refactor.
 */
import { WebGPURenderer, StorageBufferAttribute } from "three/webgpu";
import { Fn, float, instanceIndex, storage, uniform } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { makeSignCounter } from "../../src/rt/intersect/nsign";
import { NodeType } from "../../src/algorithm/interpolation";
import { SIGNCOUNTER_CASES } from "./signcounter-cases.mjs";

declare global {
  interface Window {
    __signCounterResults?: Record<string, number>;
  }
}

type TSLNode = Node<"float">;

/** The case files use the NodeType string values; map back to the enum. */
const NODE_TYPES: Record<string, NodeType> = {
  [NodeType.equidistant]: NodeType.equidistant,
  [NodeType.chebyshev]: NodeType.chebyshev,
  [NodeType.chebyshevLobatto]: NodeType.chebyshevLobatto,
};

async function main() {
  const renderer = new WebGPURenderer();
  await renderer.init();

  const results: NonNullable<Window["__signCounterResults"]> = {};

  for (const c of SIGNCOUNTER_CASES) {
    // Per-case interval as uniforms; degree/nodeType are structural (baked).
    const a = uniform(c.a);
    const b = uniform(c.b);
    // f as a Fn — matches how the intersector passes evalF-based closures.
    const f = Fn(([t]: [TSLNode]): TSLNode => c.f(t));
    const nsign = makeSignCounter(f, c.degree, NODE_TYPES[c.nodeType]);

    const out = new Float32Array(1);
    const outAttr = new StorageBufferAttribute(out, 1);
    const outBuf = storage(outAttr, "float", 1);

    const computeNode = Fn(() => {
      const cnt = nsign(a, b);
      outBuf.element(instanceIndex).assign(float(cnt));
    })().compute(1);

    await renderer.computeAsync(computeNode);
    const buf = await renderer.getArrayBufferAsync(outAttr);
    results[c.name] = new Float32Array(buf)[0];
  }

  window.__signCounterResults = results;
  document.documentElement.dataset.status = "rendered";
}

main().catch((err) => {
  console.error(err);
  document.documentElement.dataset.status = `error: ${err?.message ?? err}`;
});
