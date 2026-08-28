/**
 * Browser side of the GPU finder tests: for each case in cases.mjs, build the
 * root finder via the production TSL path (buildRootFinderTSL + compileToTSL),
 * run it in a compute dispatch, and read the hit buffer back. Results land on
 * window.__results; status on document.documentElement.dataset.status, same
 * hook convention as the app (AGENTS.md verification workflow).
 */
import { WebGPURenderer, StorageBufferAttribute } from "three/webgpu";
import {
  Fn,
  If,
  float,
  instanceIndex,
  storage,
  uniform,
  vec3,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import { parseProgram } from "../../src/expression/parser";
import { compileProgram, type TSLNode } from "../../src/expression/compile-tsl";
import {
  buildInterpolation,
  quadraticClipMatrix,
} from "../../src/algorithm/interpolation";
import { buildRootFinderTSL } from "../../src/rt/finder";
import { CASES, MAX_ROOTS, STRIDE } from "./cases.mjs";

declare global {
  interface Window {
    __results?: Record<
      string,
      Record<string, { count: number; roots: number[][] }>
    >;
  }
}

type Vec3Node = Node<"vec3">;

async function main() {
  const renderer = new WebGPURenderer();
  await renderer.init();

  const results: NonNullable<Window["__results"]> = {};

  for (const c of CASES) {
    const prog = parseProgram(c.src);
    const expr = prog.expr;
    const { nodes, B } = buildInterpolation("equidistant", c.degree);
    const B3 = quadraticClipMatrix();
    // Refinement knobs fixed at the app defaults: value-level tolerance
    // uniform + structural iteration cap.
    const tolerance = uniform(1e-5);
    const finder = buildRootFinderTSL({
      degree: c.degree,
      nodes,
      B,
      B3,
      tolerance,
      maxIterations: 24,
    });

    const out = new Float32Array(STRIDE);
    const outAttr = new StorageBufferAttribute(out, 1);
    const outBuf = storage(outAttr, "float", STRIDE);

    const origin = vec3(...(c.origin as [number, number, number]));
    const dir = vec3(...(c.dir as [number, number, number]));
    const backToFront = uniform(0);
    // bounds as uniforms so one compute node serves all variants; the absent
    // side uses the neutral element for the clamp (−1e30 for max, +1e30 for
    // min), which the sphere clip always dominates — equivalent to omission.
    const boundL = uniform(-1e30);
    const boundU = uniform(1e30);

    // ray(t) = origin + t * dir; evalF has no zoom/params (test rays are
    // pre-scaled, expressions parameter-free)
    const ray = (t: TSLNode): Vec3Node => origin.add(dir.mul(t));
    const defs = prog.defs.map((d) => ({ name: d.name, node: d.expr.node }));
    const evalF = (point: Vec3Node): TSLNode =>
      compileProgram(defs, [expr.node], {
        x: point.x,
        y: point.y,
        z: point.z,
        params: {},
      })[0];

    const computeNode = Fn(() => {
      // instanceIndex is uint; storage element() wants a uint index. The
      // dispatch is a single invocation, so base = 0 and only the within-case
      // offset is needed — computed in float (finder's domain) and converted.
      const base = instanceIndex.mul(STRIDE);
      const count = float(0).toVar();
      outBuf.element(base).assign(0);
      finder.find(
        ray,
        evalF,
        {
          backToFront: backToFront.greaterThan(0.5),
          bounds: { l: boundL, u: boundU },
        },
        (t, p) => {
          If(count.lessThan(MAX_ROOTS), () => {
            const slot = base.add(count.mul(4).add(1).toUint());
            outBuf.element(slot).assign(t);
            outBuf.element(slot.add(1)).assign(p.x);
            outBuf.element(slot.add(2)).assign(p.y);
            outBuf.element(slot.add(3)).assign(p.z);
            count.assign(count.add(1));
            outBuf.element(base).assign(count);
          });
        },
      );
    })().compute(1);

    results[c.name] = {};
    for (const v of c.variants) {
      out.fill(0);
      backToFront.value = v.backToFront ? 1 : 0;
      boundL.value = v.bounds?.l ?? -1e30;
      boundU.value = v.bounds?.u ?? 1e30;
      await renderer.computeAsync(computeNode);
      const buf = await renderer.getArrayBufferAsync(outAttr);
      const f32 = new Float32Array(buf);
      const count = f32[0];
      const roots: number[][] = [];
      for (let i = 0; i < count; i++) {
        roots.push([...f32.slice(1 + i * 4, 1 + i * 4 + 4)]);
      }
      // key includes bounds so variants differing only in bounds don't collide
      const key = `${v.backToFront ? "btf" : "ftb"}${v.bounds ? ` l=${v.bounds.l ?? "-"} u=${v.bounds.u ?? "-"}` : ""}`;
      results[c.name][key] = { count, roots };
    }
  }

  window.__results = results;
  document.documentElement.dataset.status = "rendered";
}

main().catch((err) => {
  console.error(err);
  document.documentElement.dataset.status = `error: ${err?.message ?? err}`;
});
