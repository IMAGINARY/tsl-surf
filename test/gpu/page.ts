/**
 * Browser side of the GPU intersector tests: for each case in cases.mjs,
 * build the intersector via the production TSL path (intersect +
 * compileProgram), run it in a compute dispatch, and read the hit buffer
 * back. Results land on window.__results; status on
 * document.documentElement.dataset.status, same hook convention as the app
 * (AGENTS.md verification workflow).
 *
 * A case is either single-surface (`src`/`degree`) or multi-surface
 * (`surfaces: [{src, degree}, …]` — the nsign-sum union). Each recorded root
 * is (t, point xyz, contributing surface index).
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
import { Vector3 } from "three";
import type Node from "three/src/nodes/core/Node.js";
import { parseProgram } from "../../src/expression/parser";
import { compileProgram, type TSLNode } from "../../src/expression/compile-tsl";
import { clipToUnitSphere } from "../../src/rt/clip";
import { defaultMaxSteps, intersect } from "../../src/rt/intersect";
import { NodeType } from "../../src/algorithm/interpolation";
import { normalizedRay, type NormalizedVec3Node } from "../../src/rt/types";
import { CASES, MAX_ROOTS, STRIDE, ROOT_SLOTS } from "./cases.mjs";

declare global {
  interface Window {
    __results?: Record<
      string,
      Record<string, { count: number; roots: number[][] }>
    >;
  }
}

type Vec3Node = Node<"vec3">;

/** Normalize a case to the multi-surface shape. */
function surfacesOf(c: any): { src: string; degree: number }[] {
  return c.surfaces ?? [{ src: c.src, degree: c.degree }];
}

async function main() {
  const renderer = new WebGPURenderer();
  await renderer.init();

  const results: NonNullable<Window["__results"]> = {};

  for (const c of CASES) {
    const surfDefs = surfacesOf(c);
    const parsed = surfDefs.map((s) => ({
      prog: parseProgram(s.src),
    }));
    // Refinement knobs fixed at the app defaults: value-level tolerance
    // uniform + structural iteration cap.
    const tolerance = uniform(1e-5);

    const out = new Float32Array(STRIDE);
    const outAttr = new StorageBufferAttribute(out, 1);
    const outBuf = storage(outAttr, "float", STRIDE);

    // Per-variant ray as uniforms so one compute node serves all variants.
    const origin = uniform(new Vector3());
    const dir = uniform(new Vector3());
    const firstOnly = uniform(0);
    // bounds as uniforms so one compute node serves all variants; the absent
    // side uses the neutral element for the clamp (−1e30 for max, +1e30 for
    // min), which the sphere clip always dominates — equivalent to omission.
    const boundL = uniform(-1e30);
    const boundU = uniform(1e30);

    // ray(t) = origin + t * dir; evalF has no zoom/params (test rays are
    // pre-scaled, expressions parameter-free). The constructor normalizes the
    // dir at runtime, so cases.mjs dirs need not be pre-normalized.
    const ray = normalizedRay(origin, dir as unknown as NormalizedVec3Node);
    const evaluators = parsed.map((p) => {
      const defs = p.prog.defs.map((d) => ({
        name: d.name,
        node: d.expr.node,
      }));
      return (point: Vec3Node): TSLNode =>
        compileProgram(defs, [p.prog.expr.node], {
          x: point.x,
          y: point.y,
          z: point.z,
          params: {},
        })[0];
    });

    const computeNode = Fn(() => {
      // Shared Fn-wrapped evaluators, as the app builds them (one Fn
      // instance per surface, called from every sample site).
      const evalFns = evaluators.map((evalF) =>
        Fn(([pt]: [Vec3Node]) => evalF(pt)),
      );
      // instanceIndex is uint; storage element() wants a uint index. The
      // dispatch is a single invocation, so base = 0 and only the within-case
      // offset is needed — computed in float (the intersector's domain) and
      // converted.
      const base = instanceIndex.mul(STRIDE);
      const count = float(0).toVar();
      outBuf.element(base).assign(0);
      // The intersector reports the contributing surface index directly via
      // onRoot(t, contributor); the dispatch-free write records (t, point,
      // surface) per root.
      // The caller resolves the unit-sphere clip and gates the search on its
      // validity; bounds are the resolved interval (sentinel uniforms keep an
      // omitted side at the clip value).
      const { l, u, valid } = clipToUnitSphere(ray);
      If(valid, () => {
        intersect(
          evaluators.map((evalF, i) => ({
            desc: {
              degree: surfDefs[i].degree,
              nodeType: NodeType.equidistant,
            },
            p: (t: TSLNode) => evalFns[i](ray.at(t)),
            enabled: uniform(true),
          })),
          { l: l.max(boundL), u: u.min(boundU) },
          (t, contributor) => {
            const p = ray.at(t);
            If(count.lessThan(MAX_ROOTS), () => {
              const slot = base.add(count.mul(ROOT_SLOTS).add(1).toUint());
              outBuf.element(slot).assign(t);
              outBuf.element(slot.add(1)).assign(p.x);
              outBuf.element(slot.add(2)).assign(p.y);
              outBuf.element(slot.add(3)).assign(p.z);
              outBuf.element(slot.add(4)).assign(float(contributor));
              count.assign(count.add(1));
              outBuf.element(base).assign(count);
            });
            // stop flag: firstOnly ends the traversal after the first root
            return firstOnly.greaterThan(0.5);
          },
          {
            tolerance,
            maxIterations: 24,
            maxSteps: defaultMaxSteps(
              surfDefs.reduce((a, s) => a + s.degree, 0),
              surfDefs.length,
            ),
          },
        );
      });
    })().compute(1);

    results[c.name] = {};
    for (const v of c.variants) {
      out.fill(0);
      firstOnly.value = v.firstOnly ? 1 : 0;
      boundL.value = v.bounds?.l ?? -1e30;
      boundU.value = v.bounds?.u ?? 1e30;
      const o = c.origin as [number, number, number];
      const d = (v.dir ?? c.dir) as [number, number, number];
      origin.value.set(...o);
      dir.value.set(...d);
      await renderer.computeAsync(computeNode);
      const buf = await renderer.getArrayBufferAsync(outAttr);
      const f32 = new Float32Array(buf);
      const count = f32[0];
      const roots: number[][] = [];
      for (let i = 0; i < count; i++) {
        roots.push([
          ...f32.slice(1 + i * ROOT_SLOTS, 1 + i * ROOT_SLOTS + ROOT_SLOTS),
        ]);
      }
      // key includes bounds and dir so variants differing only in either don't collide
      const key = `${v.firstOnly ? "first" : "all"}${v.bounds ? ` l=${v.bounds.l ?? "-"} u=${v.bounds.u ?? "-"}` : ""}${v.dir ? ` dir=${v.dir.join(",")}` : ""}`;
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
