import { Fn, If, float, and } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { DefinitionTSL, TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import type { AmbientLight, DirectionalLight } from "three";
import type { NodeType } from "./algorithm/interpolation";
import {
  buildRtParts,
  finalizeFragment,
  type SurfaceStandardMaterialProperties,
} from "./rt";

/** One surface of the union: its expression, gradient, defs, degree data,
 *  material, and value-level enable flag. */
export interface SurfacePart {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  /** Sub-expression definitions in source order (bodies may ref earlier defs).
   *  May include synthesized `name$d{v}` derivative defs (appended after the
   *  user defs) that `gradAst`'s refs resolve to — see differentiateProgram. */
  defs: readonly DefinitionTSL[];
  material: {
    readonly front: SurfaceStandardMaterialProperties;
    readonly back: SurfaceStandardMaterialProperties;
  };
  /** Value-level enable: true renders the surface, false skips it (its nsign
   *  contributes 0 to the per-interval sum). Never a rebuild. */
  enabled: Node<"bool">;
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation node family (equidistant / chebyshev / …). */
  nodeType: NodeType;
}

export interface SurfaceConfig {
  /** The K surfaces (K is a build-time constant — structural on add/remove). */
  surfaces: SurfacePart[];
  /** Parameter uniforms shared across all surfaces (unified namespace). */
  params: Record<string, TSLNode>;
  zoom: UniformNode<"float", number>;
  /** The scene's directional rig, evaluated per-hit by the stock lighting
   *  model (positions/colors are value-level, read live). */
  sceneLights: DirectionalLight[];
  /** The scene's ambient fill, included in the stock rig so the indirect
   *  diffuse term matches a mesh lit by the same scene. */
  ambient?: AmbientLight;
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/**
 * Fragment-color node for the implicit-surface ray tracer — assembly only.
 * All shader construction lives in the rt parts (rt/parts.ts builds them,
 * rt/intersect.ts drives the search, rt/shade.ts owns lighting +
 * compositing); this function wires them into the final vec4:
 *
 *   ray (box-local, from the live camera) → clip (unit sphere) → intersectAll
 *   (nsign-sum union, ADR-0001; per-hit fold + ONE held lighting
 *   evaluation) → depth write +
 *   premultiplied → straight alpha for the material's normal blending.
 *
 * Degree-dependent work is unrolled in JS per surface inside the
 * intersector; only the DFS and the bisection are runtime Loops (AGENTS.md
 * invariants).
 */
export function buildSurfaceColorNode(cfg: SurfaceConfig): Node<"vec4"> {
  const { ray, clip, compositor, intersectAll } = buildRtParts(cfg);

  const surfaceColor = Fn(() => {
    const { nRay } = ray(); // originates at the camera
    const { l, u, valid } = clip(nRay);
    const inFrontOfCamera = u.greaterThan(float(0.0));
    If(and(valid, inFrontOfCamera), () => {
      const bounds = { l: l.max(float(0.0)), u };
      intersectAll(nRay, { bounds });
    });
    return finalizeFragment(compositor.color, compositor.hitDepth);
  });

  return surfaceColor();
}
