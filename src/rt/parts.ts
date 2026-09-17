import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { Fn, If, float, int, struct, vec3 } from "three/tsl";
import type { AmbientLight, DirectionalLight } from "three";
import type { DefinitionTSL, TSLNode } from "../expression/compile-tsl";
import type { GenNode } from "../expression/ast";
import { buildRay, type BoxLocalRay } from "./ray";
import { makeEvaluators, type SurfaceEvaluators } from "./evaluator";
import { clipToUnitSphere, type ClipResult } from "./clip";
import {
  makeCompositor,
  selectMaterial,
  type Compositor,
  type ShadeValues,
} from "./shade";
import {
  defaultMaxSteps,
  makeIntersector,
  type Intersector,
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
 * Per-hit shade values as a TSL struct: the per-surface shade Fn result,
 * dispatched by the contributor. `ShadeStruct` is declared once; every
 * surface's Fn returns it. Members are read with `member()`.
 */
const ShadeStruct = struct({
  gradient: "vec3",
  diffuse: "vec3",
  specular: "vec3",
  roughness: "float",
  alpha: "float",
});

/**
 * Struct member read (`Node.prototype.get`) — untyped in @types/three, so
 * reached through a documented cast (same gap family as the lighting nodes).
 */
function member(node: unknown, name: string): TSLNode {
  return (node as { get(name: string): TSLNode }).get(name);
}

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

/**
 * `intersectAll` options. The higher-level pipeline is lenient — unlike the
 * strict `IntersectOptions` the intersector demands, `bounds` defaults to the
 * bare sphere clip and `maxSteps` to `defaultMaxSteps(ΣNᵢ, K)`.
 */
export interface IntersectAllOptions {
  /** Clamp on the sphere-clipped interval; omit a side for the clip value. */
  bounds?: { l?: TSLNode; u?: TSLNode };
  /** DFS step cap; defaults to `defaultMaxSteps(totalDegree, K)`. */
  maxSteps?: number;
}

/** The per-surface parts: the evaluator Fns. Shading is resolved by the
 *  contributor dispatch in `intersectAll` (see `shadeAt`). */
export interface RtSurfacePart extends SurfaceEvaluators {}

/**
 * The TSL building blocks of the surface shader, constructed once per
 * structural rebuild:
 *
 * - `ray()` — box-local ray from the live camera + fragment position
 * - `clip(ray)` — unit-sphere clip (pure value math)
 * - `surfaces[i]` — per-surface `evalF`/`evalGrad` shader Fns
 * - `compositor` — the shared premultiplied front-to-back accumulator and
 *   the ONE stock lighting evaluation (see shade.ts: a second context or a
 *   branch-scoped `shade` read renders black)
 * - `intersector` — `intersect(ray, [{desc, p(t), enabled}], {onRoot})`,
 *   the nsign-sum union (ADR-0001), roots front-to-back; root-finding only
 * - `intersectAll(ray, opts)` — the pre-wired standard pipeline: per-surface
 *   struct-returning shade Fns + the contributor dispatch + compositing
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
   * dispatch), then an unrolled `If(contributor == i)/ElseIf` chain resolves
   * the shade values (only the contributor's struct-returning shade Fn runs),
   * and ONE `compositor.apply` — outside that dispatch — reads the shared
   * lighting context, composites the hit, and returns the opacity-saturation
   * stop flag.
   *
   * The stock lighting context is read exactly once per hit, always outside
   * the contributor dispatch — a branch-scoped read would leave later
   * branches with stale accumulators (see AGENTS.md).
   */
  intersectAll(ray: NormalizedRay, opts?: IntersectAllOptions): void;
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
   * the front/back side-selected material. Wrapped in one struct-returning Fn
   * per surface (`shadeFns`) and called only for the contributor, inside its
   * dispatch branch. `viewDir` is the materialized box-local view direction
   * from `intersectAll` (its `.toVar()` must live at the common ancestor of
   * the dispatch branches — see there).
   */
  const shadeAt = (i: number, point: Vec3Node, viewDir: NormalizedVec3Node) => {
    const gradient = normalizedVec3(evaluators[i].evalGrad(point));
    const isFront = gradient.dot(viewDir).greaterThanEqual(0) as Node<"bool">;
    return { gradient, ...selectMaterial(surfaces[i].material, isFront) };
  };

  const intersectAll = (r: NormalizedRay, opts: IntersectAllOptions = {}) => {
    const comp = getCompositor();
    const K = surfaces.length;
    const totalDegree = surfaces.reduce((acc, s) => acc + s.degree, 0);
    // Materialize the box-local view direction ONCE, at the common ancestor of
    // the per-surface shade dispatch branches. TSL emits a shared node's var at
    // whichever use builds first; if that use is inside a dispatch branch, the
    // out-of-branch use (faceForwardNormal in compositor.apply) reads an
    // uninitialized var — the affected surface's normal collapses to zero and
    // it renders ambient-only (K-dependent). Same for `point` in onRoot.
    const viewDir = ray().nViewDir.toVar() as unknown as NormalizedVec3Node;

    // One struct-returning shade Fn per surface, built here so it closes over
    // the materialized `viewDir`. Called ONLY for the contributor, inside its
    // dispatch branch (Fns are structurally branch-safe: function-local state,
    // like the bisector).
    const shadeFns = surfaces.map((_, i) =>
      Fn(([point]: [Vec3Node]) => {
        const v = shadeAt(i, point, viewDir);
        return ShadeStruct(
          v.gradient,
          v.diffuse,
          v.specular,
          v.roughness,
          v.alpha,
        );
      }),
    );

    intersector.intersect(
      r,
      surfaces.map((s, i) => ({
        desc: { degree: s.degree, nodeType: s.nodeType },
        p: (t: TSLNode) => evaluators[i].evalF(r.at(t)),
        enabled: s.enabled,
      })),
      {
        bounds: opts.bounds ?? {},
        maxSteps: opts.maxSteps ?? defaultMaxSteps(totalDegree, K),
        // The intersector reports (t, contributor); the contributor dispatch
        // and the single stock lighting read live here (caller side).
        onRoot: (t, contributor) => {
          // Materialize the hit point at the COMMON ANCESTOR of the dispatch
          // branches (shared node — see the viewDir note above).
          const point = r.at(t).toVar();
          // Shared per-hit inputs: assigned inside the contributing surface's
          // branch, read branch-free afterwards.
          const gradient = vec3(0).toVar();
          const diffuse = vec3(0).toVar();
          const specular = vec3(0).toVar();
          const roughness = float(0.5).toVar();
          const alpha = float(0).toVar();
          // Contributor dispatch, JS-unrolled over K (invariant 2): each
          // branch runs ONLY that surface's shade Fn. An explicit If/ElseIf
          // chain is used, not TSL `Switch`/`Case` — verified on GPU that
          // `Switch`'s Case bodies do not apply their side-effecting
          // assignments here (`If`/`ElseIf` is the proven primitive).
          let dispatch: ReturnType<typeof If> | null = null;
          for (let i = 0; i < K; i++) {
            const shadeFn = shadeFns[i];
            const body = () => {
              const v = shadeFn(point);
              gradient.assign(member(v, "gradient"));
              diffuse.assign(member(v, "diffuse"));
              specular.assign(member(v, "specular"));
              roughness.assign(member(v, "roughness"));
              alpha.assign(member(v, "alpha"));
            };
            const cond = contributor.equal(int(i));
            dispatch =
              dispatch === null ? If(cond, body) : dispatch.ElseIf(cond, body);
          }
          // The single stock lighting read stays OUTSIDE the dispatch: a
          // branch-scoped read would leave later branches with stale
          // accumulators (see AGENTS.md).
          const shaded: ShadeValues = {
            gradient: gradient as unknown as NormalizedVec3Node,
            diffuse,
            specular,
            roughness,
            alpha,
          };
          return comp.apply(point, shaded, viewDir);
        },
      },
    );
  };

  return {
    ray,
    clip: clipToUnitSphere,
    surfaces: evaluators,
    get compositor() {
      return getCompositor();
    },
    intersector,
    intersectAll,
  };
}
