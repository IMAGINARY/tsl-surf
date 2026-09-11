import { Fn, vec3, vec4, depth, float } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import {
  compileProgram,
  type DefinitionTSL,
  type TSLNode,
} from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import type { AmbientLight, DirectionalLight } from "three";
import {
  buildRootFinderTSL,
  boxLocalRay,
  makeCompositeHitShader,
  type MaterialParams,
  type Vec3Node,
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
  material: MaterialParams;
  /** Value-level enable: true renders the surface, false skips it (its nsign
   *  contributes 0 to the per-interval sum). Never a rebuild. */
  enabled: Node<"bool">;
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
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
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
}

/**
 * Fragment-color node for the implicit-surface ray tracer — orchestration
 * only. The bounding box is the proxy geometry: per fragment, the live scene
 * camera and the box's inverse world matrix give a ray in **box-local space**
 * (rt/ray.ts), where the expressions Fᵢ and the unit-sphere clip live —
 * transforming the box transforms the surfaces. The intersection finder
 * (rt/finder.ts) locates roots of the union via the nsign-sum scheme
 * (ADR-0001); each is shaded with its own surface's material and
 * over-composited (rt/shade.ts). Degree-dependent work is unrolled in JS per
 * surface inside the finder; only the DFS and the bisection are runtime Loops
 * (see AGENTS.md invariants).
 */
export function buildSurfaceColorNode(cfg: SurfaceConfig): Node<"vec4"> {
  const { surfaces, params, zoom, B3, tolerance, maxIterations } = cfg;

  const finder = buildRootFinderTSL({
    surfaces: surfaces.map((s) => ({
      degree: s.degree,
      nodes: s.nodes,
      B: s.B,
    })),
    B3,
    tolerance,
    maxIterations,
  });

  // Fᵢ(point) = funᵢ(point / zoom); point is in box-local space.
  const evaluators = surfaces.map((s) => {
    const evalF = (point: Vec3Node): TSLNode => {
      const ctx = {
        x: point.x.div(zoom),
        y: point.y.div(zoom),
        z: point.z.div(zoom),
        params,
      };
      return compileProgram(s.defs, [s.ast], ctx)[0];
    };
    const evalGrad = (point: Vec3Node): Vec3Node => {
      const ctx = {
        x: point.x.div(zoom),
        y: point.y.div(zoom),
        z: point.z.div(zoom),
        params,
      };
      const [gx, gy, gz] = compileProgram(s.defs, s.gradAst, ctx);
      return vec3(gx, gy, gz);
    };
    return { evalF, evalGrad };
  });

  const surfaceColor = Fn(() => {
    const { nRay, nViewDir, localToWorldDir } = boxLocalRay();

    const hit = makeCompositeHitShader(
      nViewDir,
      localToWorldDir,
      cfg.sceneLights,
      cfg.ambient,
    );
    surfaces.forEach((s, i) =>
      hit.prepareSurface(s.material, evaluators[i].evalGrad),
    );

    // ray originates at the camera: skip the t<0 half of the sphere interval
    // (behind the eye). No upper bound — the sphere clip's u already caps t.
    // Front-to-back traversal; a hit's stop flag (opacity saturated) ends
    // the search early.
    finder.find(
      nRay,
      surfaces.map((s, i) => ({
        evalF: evaluators[i].evalF,
        enabled: s.enabled,
      })),
      { bounds: { l: float(0.0) } },
      (_t, point, surfaceIndex) => hit.onHit(point, surfaceIndex),
    );

    // overwrites the default positionView-based depth (setupDepth runs before
    // the color node, so this later assignment wins); toStack required: bare
    // assigns at Fn top level are not emitted
    depth.assign(hit.hitDepth).toStack();

    // convert premultiplied → straight alpha for standard transparent blending
    const outA = hit.color.a;
    const outRGB = hit.color.rgb.div(outA.max(1e-4));
    return vec4(outRGB, outA);
  });

  return surfaceColor();
}
