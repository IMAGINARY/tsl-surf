import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { AmbientLight, DirectionalLight } from "three";
import type { DefinitionTSL, TSLNode } from "../expression/compile-tsl";
import type { GenNode } from "../expression/ast";
import { buildRay, type BoxLocalRay } from "./ray";
import { makeEvaluators, type SurfaceEvaluators } from "./evaluator";
import { clipToUnitSphere, type ClipResult } from "./clip";
import { makeCompositor, selectMaterial, type Compositor } from "./shade";
import {
  makeIntersector,
  type Intersector,
  type IntersectOptions,
} from "./intersect";
import type { MaterialParams } from "./material";
import type { NodeType } from "../algorithm/interpolation";
import {
  normalizedVec3,
  type NormalizedRay,
  type NormalizedVec3Node,
  type Vec3Node,
} from "./types";

/**
 * One surface of the union: everything the shader parts need — expression
 * data (defs/ast/gradient), material, value-level enable flag, and the
 * build-time intersection signature (degree/nodeType).
 */
export interface RtSurfaceInput {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  /** Sub-expression definitions in source order, including synthesized
   *  `name$d{v}` derivative defs (see differentiateProgram). */
  defs: readonly DefinitionTSL[];
  material: MaterialParams;
  /** Value-level enable: false skips the surface. Never a rebuild. */
  enabled: Node<"bool">;
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation node family (equidistant / chebyshev / …). */
  nodeType: NodeType;
}

export interface RtPartsConfig {
  /** The K surfaces (K is a build-time constant — structural on add/remove). */
  surfaces: RtSurfaceInput[];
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

/** The per-surface parts: evaluator Fns plus the shade-values callback. */
export interface RtSurfacePart extends SurfaceEvaluators {
  /** Branch-safe shade values for this surface at a box-local hit point. */
  shade: (point: Vec3Node) => {
    gradient: NormalizedVec3Node;
    diffuse: Node<"vec3">;
    specular: Node<"vec3">;
    roughness: Node<"float">;
    alpha: Node<"float">;
  };
}

/**
 * The TSL building blocks of the surface shader, constructed once per
 * structural rebuild:
 *
 * - `ray()` — box-local ray from the live camera + fragment position
 * - `clip(ray)` — unit-sphere clip (pure value math)
 * - `surfaces[i]` — per-surface `evalF`/`evalGrad` shader Fns plus the
 *   branch-safe `shade(point)` values (gradient + front/back material select)
 * - `compositor` — the shared premultiplied front-to-back accumulator and
 *   the ONE stock lighting evaluation (see shade.ts: a second context or a
 *   branch-scoped `shade` read renders black)
 * - `intersector` — `intersect(ray, [{desc, p(t), enabled, shade}], opts)`,
 *   the nsign-sum union (ADR-0001), roots front-to-back
 * - `intersectAll(ray, opts)` — the pre-wired standard pipeline (below)
 *
 * Construction is lazy: nothing emits `.toVar()`/`If`/`Loop` until the parts
 * are invoked inside the caller's Fn body (AGENTS.md invariant 3).
 */
export interface RtParts {
  ray: () => BoxLocalRay;
  clip: (ray: NormalizedRay) => ClipResult;
  surfaces: RtSurfacePart[];
  compositor: Compositor;
  intersector: Intersector;
  /**
   * The standard hit pipeline over all configured surfaces. Per accepted
   * root the traversal refines the contributing surface (branch-local
   * dispatch), then `onRoot` runs dispatch-free: the per-surface shade
   * inputs are select()ed by the contributor into one folded input and ONE
   * `compositor.apply` reads the shared lighting context, composites the
   * hit, and returns the opacity-saturation stop flag.
   *
   * The stock lighting context is read exactly once per hit, always outside
   * the dispatch branches — a branch-scoped read would leave later branches
   * with stale accumulators (see AGENTS.md).
   */
  intersectAll(ray: NormalizedRay, opts?: IntersectOptions): void;
}

export function buildRtParts(cfg: RtPartsConfig): RtParts {
  const { surfaces, params, zoom, sceneLights, ambient } = cfg;

  const evaluators = surfaces.map((s) =>
    makeEvaluators(s.defs, s.ast, s.gradAst, params, zoom),
  );
  const intersector = makeIntersector({
    tolerance: cfg.tolerance,
    maxIterations: cfg.maxIterations,
  });

  // Lazily materialized on first use — always inside an active Fn body.
  let rayParts: BoxLocalRay | null = null;
  let compositor: Compositor | null = null;

  const ray = (): BoxLocalRay => (rayParts ??= buildRay());
  const getCompositor = (): Compositor =>
    (compositor ??= makeCompositor(sceneLights, ambient));

  /**
   * Per-surface shade values at a box-local hit point: the unit gradient plus
   * the front/back side-selected material. Pure value math, branch-safe — the
   * intersector select()s the contributor's values across surfaces.
   */
  const shadeAt = (i: number, point: Vec3Node) => {
    const gradient = normalizedVec3(evaluators[i].evalGrad(point));
    const isFront = gradient
      .dot(ray().nViewDir)
      .greaterThanEqual(0) as Node<"bool">;
    return { gradient, ...selectMaterial(surfaces[i].material, isFront) };
  };

  const intersectAll = (r: NormalizedRay, opts: IntersectOptions = {}) => {
    const comp = getCompositor();
    const viewDir = ray().nViewDir;

    intersector.intersect(
      r,
      surfaces.map((s, i) => ({
        desc: { degree: s.degree, nodeType: s.nodeType },
        p: (t: TSLNode) => evaluators[i].evalF(r.at(t)),
        enabled: s.enabled,
        // Pure value math — the intersector select()s the contributing
        // surface's values value-level, branch-free.
        shade: (_t, point) => shadeAt(i, point),
      })),
      {
        ...opts,
        onRoot: (t, shaded) => comp.apply(r.at(t), shaded, viewDir),
      },
    );
  };

  return {
    ray,
    clip: clipToUnitSphere,
    surfaces: evaluators.map((ev, i) => ({
      ...ev,
      get shade() {
        return (point: Vec3Node) => shadeAt(i, point);
      },
    })),
    get compositor() {
      return getCompositor();
    },
    intersector,
    intersectAll,
  };
}
