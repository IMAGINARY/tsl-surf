import { Fn, vec3 } from "three/tsl";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import {
  compileProgram,
  type DefinitionTSL,
  type TSLNode,
} from "../expression/compile-tsl";
import type { GenNode } from "../expression/ast";
import type { TSLFn, Vec3Node } from "./types";

/**
 * Evaluators for one surface: the expression Fᵢ and its gradient ∇Fᵢ as TSL
 * shader functions. Both are built once per shader (structural) and called
 * from TSL code — the intersector calls `evalF` per Bernstein sample, the
 * shading per accepted hit.
 *
 * Point-domain binding: the shader works in box-local space, so each call
 * evaluates at `point / zoom` (the chain-rule factor on the gradient is a
 * uniform scale that cancels under normalization — AGENTS.md invariant 5).
 */
export interface SurfaceEvaluators {
  /** Fᵢ(point) as a TSL function — point in box-local space. */
  evalF: TSLFn<[Vec3Node], TSLNode>;
  /** ∇Fᵢ(point) as a TSL function — point in box-local space. */
  evalGrad: TSLFn<[Vec3Node], Vec3Node>;
}

/**
 * Build the per-surface evaluator pair. `defs` are the surface's sub-
 * expression definitions in source order (including synthesized `name$d{v}`
 * derivative defs); `ast` the surface expression, `gradAst` its three partial
 * derivatives. `compileProgram` emits each def once per call as a `.toVar()`
 * — the Fn() wrappers keep that emission inside a shader function body, so
 * repeated calls (the intersector samples Fᵢ Nᵢ+1 times per interval) are
 * function CALLs, not inlined re-emissions.
 */
export function makeEvaluators(
  defs: readonly DefinitionTSL[],
  ast: GenNode,
  gradAst: readonly [GenNode, GenNode, GenNode],
  params: Record<string, TSLNode>,
  zoom: UniformNode<"float", number>,
): SurfaceEvaluators {
  const evalF = Fn(
    ([point]: [Vec3Node]): TSLNode => {
      return compileProgram(defs, [ast], {
        x: point.x.div(zoom),
        y: point.y.div(zoom),
        z: point.z.div(zoom),
        params,
      })[0];
    },
    { point: "vec3", return: "float" },
  );
  const evalGrad = Fn(
    ([point]: [Vec3Node]): Vec3Node => {
      const [gx, gy, gz] = compileProgram(defs, gradAst, {
        x: point.x.div(zoom),
        y: point.y.div(zoom),
        z: point.z.div(zoom),
        params,
      });
      return vec3(gx, gy, gz);
    },
    { point: "vec3", return: "vec3" },
  );
  return { evalF, evalGrad };
}
