/**
 * Browser side of the GPU traverse-helper tests: runs the production heap
 * index helpers (gets/next) and interval() on the ids from traverse-cases.mjs
 * in batched compute dispatches (one invocation per id) and reads the results
 * back. Results land on window.__traverseResults; status on
 * document.documentElement.dataset.status, same hook convention as the app
 * (AGENTS.md verification workflow).
 *
 * Unlike page.ts (which exercises the helpers through the whole intersector),
 * this page pins their limits in ISOLATION: exact level detection over the
 * full uint range (depth 31), the ctz-based DFS successor, and the
 * integer-numerator / exact-reciprocal interval form — including the
 * id = 2^32 - 1 boundary that the old id+1 form would wrap.
 */
import { WebGPURenderer, StorageBufferAttribute } from "three/webgpu";
import { Fn, float, instanceIndex, storage } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { gets, interval, next } from "../../src/rt/intersect/traverse";
import {
  GETS_CASES,
  INTERVAL_CASES,
  INTERVAL_L,
  INTERVAL_U,
  NEXT_CASES,
} from "./traverse-cases.mjs";

declare global {
  interface Window {
    __traverseResults?: {
      gets: Record<string, number>;
      next: Record<string, number>;
      interval: Record<string, [number, number]>;
    };
  }
}

type UintNode = Node<"uint">;

async function main() {
  const renderer = new WebGPURenderer();
  await renderer.init();

  /** One uint -> uint dispatch over `ids`; returns the readback. */
  async function runUint(
    ids: number[],
    build: (id: UintNode) => UintNode,
  ): Promise<number[]> {
    const n = ids.length;
    const inAttr = new StorageBufferAttribute(new Uint32Array(ids), 1);
    const inBuf = storage(inAttr, "uint", n).toReadOnly();
    const outAttr = new StorageBufferAttribute(new Uint32Array(n), 1);
    const outBuf = storage(outAttr, "uint", n);
    const computeNode = Fn(() => {
      outBuf
        .element(instanceIndex)
        .assign(build(inBuf.element(instanceIndex) as UintNode));
    })().compute(n);
    await renderer.computeAsync(computeNode);
    const buf = await renderer.getArrayBufferAsync(outAttr);
    return Array.from(new Uint32Array(buf));
  }

  const getsOut = await runUint(
    GETS_CASES.map((c) => c.id),
    (id) => gets(id),
  );
  const nextOut = await runUint(
    NEXT_CASES.map((c) => c.id),
    (id) => next(id),
  );

  // interval: uint id -> two floats, on the shared bracket [L, U].
  const n = INTERVAL_CASES.length;
  const inAttr = new StorageBufferAttribute(
    new Uint32Array(INTERVAL_CASES.map((c) => c.id)),
    1,
  );
  const inBuf = storage(inAttr, "uint", n).toReadOnly();
  const aAttr = new StorageBufferAttribute(new Float32Array(n), 1);
  const bAttr = new StorageBufferAttribute(new Float32Array(n), 1);
  const aBuf = storage(aAttr, "float", n);
  const bBuf = storage(bAttr, "float", n);
  const computeNode = Fn(() => {
    const { a, b } = interval(
      float(INTERVAL_L),
      float(INTERVAL_U),
      inBuf.element(instanceIndex) as UintNode,
    );
    aBuf.element(instanceIndex).assign(a);
    bBuf.element(instanceIndex).assign(b);
  })().compute(n);
  await renderer.computeAsync(computeNode);
  const aOut = new Float32Array(await renderer.getArrayBufferAsync(aAttr));
  const bOut = new Float32Array(await renderer.getArrayBufferAsync(bAttr));

  const results: NonNullable<Window["__traverseResults"]> = {
    gets: {},
    next: {},
    interval: {},
  };
  GETS_CASES.forEach((c, i) => (results.gets[c.name] = getsOut[i]));
  NEXT_CASES.forEach((c, i) => (results.next[c.name] = nextOut[i]));
  INTERVAL_CASES.forEach(
    (c, i) => (results.interval[c.name] = [aOut[i], bOut[i]]),
  );

  window.__traverseResults = results;
  document.documentElement.dataset.status = "rendered";
}

main().catch((err) => {
  console.error(err);
  document.documentElement.dataset.status = `error: ${err?.message ?? err}`;
});
