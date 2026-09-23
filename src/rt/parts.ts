import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { AmbientLight, DirectionalLight } from "three";
import type { DefinitionTSL, TSLNode } from "../expression/compile-tsl";
import type { GenNode } from "../expression/ast";
import { buildRay, type BoxLocalRay } from "./ray";
import { makeEvaluators, type SurfaceEvaluators } from "./evaluator";
import { clipToUnitSphere, type ClipResult } from "./clip";
import {
  makeCompositor,
  makeSurfaceShade,
  type Compositor,
  type SurfaceShade,
} from "./shade";
import {
  makeIntersector,
  type Intersector,
  type IntersectOptions,
} from "./intersect";
import type { MaterialParams } from "./material";
import type { NodeType } from "../algorithm/interpolation";
import { CameraType, type NormalizedRay } from "./types";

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
  /** Projection type for the box-local ray (default: perspective). */
  cameraType?: CameraType;
}

/** The per-surface parts: evaluator Fns plus the shade-input folder. */
export interface RtSurfacePart extends SurfaceEvaluators {
  /** Branch-safe shading inputs for this surface at a hit point. */
  shade: SurfaceShade;
}

/**
 * The TSL building blocks of the surface shader, constructed once per
 * structural rebuild:
 *
 * - `ray()` — box-local ray from the live camera + fragment position
 * - `clip(ray)` — unit-sphere clip (pure value math)
 * - `surfaces[i]` — per-surface `evalF`/`evalGrad` shader Fns plus the
 *   branch-safe `shade.fold(point)` (gradient + front/back material select)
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
  let shades: SurfaceShade[] | null = null;

  const ray = (): BoxLocalRay =>
    (rayParts ??= buildRay(cfg.cameraType ?? CameraType.perspective));
  const getCompositor = (): Compositor => {
    ray(); // shading needs the view direction
    return (compositor ??= makeCompositor(
      rayParts!.nViewDir,
      sceneLights,
      ambient,
    ));
  };
  const getShades = (): SurfaceShade[] => {
    ray();
    return (shades ??= surfaces.map((s, i) =>
      makeSurfaceShade(
        s.material,
        evaluators[i].evalGrad,
        rayParts!.nViewDir,
        rayParts!.localToWorldDir,
      ),
    ));
  };

  const intersectAll = (r: NormalizedRay, opts: IntersectOptions = {}) => {
    const comp = getCompositor();
    const surfaceShades = getShades();

    intersector.intersect(
      r,
      surfaces.map((s, i) => ({
        desc: { degree: s.degree, nodeType: s.nodeType },
        p: (t: TSLNode) => evaluators[i].evalF(r.at(t)),
        enabled: s.enabled,
        // Pure value math — the intersector select()s the contributing
        // surface's input value-level, branch-free.
        shade: (_t, point) => surfaceShades[i].fold(point),
      })),
      {
        ...opts,
        onRoot: (t, input) => comp.apply(r.at(t), input!),
      },
    );
  };

  return {
    ray,
    clip: clipToUnitSphere,
    surfaces: evaluators.map((ev, i) => ({
      ...ev,
      get shade() {
        return getShades()[i];
      },
    })),
    get compositor() {
      return getCompositor();
    },
    intersector,
    intersectAll,
  };
}
