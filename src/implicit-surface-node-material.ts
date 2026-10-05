import { NodeMaterial, BackSide } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { Fn, If, and, bool, float, uint } from "three/tsl";
import type { DefinitionTSL, TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import type { NodeType } from "./algorithm/interpolation";
import {
  buildRay,
  CameraType,
  defaultMaxSteps,
  finalizeFragment,
  intersect,
  makeCompositor,
  makeEvaluators,
  normalizedVec3,
  recenterRay,
  type MaterialPropsOf,
  type NormalizedVec3Node,
  type ShadingBackend,
  type Vec3Node,
} from "./rt";

/** One surface of the union: its expression, gradient, defs, degree data,
 *  material, and value-level enable flag. */
export interface SurfacePart<B extends ShadingBackend<any>> {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  /** Sub-expression definitions in source order (bodies may ref earlier defs).
   *  May include synthesized `name$d{v}` derivative defs (appended after the
   *  user defs) that `gradAst`'s refs resolve to — see differentiateProgram. */
  defs: readonly DefinitionTSL[];
  material: {
    readonly front: MaterialPropsOf<B>;
    readonly back: MaterialPropsOf<B>;
  };
  /** Value-level enable: true renders the surface, false skips it (its nsign
   *  contributes 0 to the per-interval sum). Never a rebuild. */
  enabled: Node<"bool">;
  /** Interpolation degree Nᵢ (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation node family (equidistant / chebyshev / …). */
  nodeType: NodeType;
}

export interface SurfaceConfig<B extends ShadingBackend<any>> {
  /** The K surfaces (K is a build-time constant — structural on add/remove). */
  surfaces: SurfacePart<B>[];
  /** Parameter uniforms shared across all surfaces (unified namespace). */
  params: Record<string, TSLNode>;
  zoom: UniformNode<"float", number>;
  /** Bisection early-stop tolerance (runtime float uniform, value-level). */
  tolerance: TSLNode;
  /** Bisection iteration cap (build-time JS number — structural). */
  maxIterations: number;
  /** Projection type for the box-local ray (default: perspective). */
  cameraType?: CameraType;
  /** Injected shading backend: owns the lighting model + material specifics. */
  shading: B;
}

/**
 * The ray-traced implicit-surface material. A dedicated `NodeMaterial`
 * subclass rather than a repurposed `MeshBasicNodeMaterial`: the fragment
 * output is entirely procedural (the ray tracer), so the material owns the
 * transparent / back-side / depth-write contract.
 *
 * Lighting is NOT delegated to the stock material-level pass. Per ray hit the
 * ray tracer evaluates the injected `ShadingBackend` (see `rt/shading/`),
 * whose per-hit shading is a real WGSL function with function-local state.
 * The material-level pass is disabled (`lights = false`). The lights come from
 * the material's own `lightsNode` when set (selective lighting), otherwise the
 * renderer-managed per-scene `LightsNode` (`builder.lightsNode`), read once in
 * `setup` — the same node stock lit materials consume, so the surface is lit
 * by whatever is in the scene with no explicit light list.
 *
 * This file is also the assembly point: `setup` wires the ray tracer parts
 * (built inline by `buildSurfaceColorNode`) into the final fragment color:
 *
 *   ray (box-local, from the live camera) → clip (unit sphere) → intersect
 *   (nsign-sum union, ADR-0001; per-hit: contributor dispatch → shade Fn →
 *   composite) → depth write + premultiplied → straight alpha for the
 *   material's normal blending.
 *
 * Degree-dependent work is unrolled in JS per surface inside the intersector;
 * only the DFS and the bisection are runtime Loops (AGENTS.md invariants).
 */
export class ImplicitSurfaceNodeMaterial<
  B extends ShadingBackend<any>,
> extends NodeMaterial {
  constructor(private readonly cfg: SurfaceConfig<B>) {
    super();
    // Lighting is evaluated per-hit inside the ray tracer's Fn (rt/shading/);
    // the material-level pass must stay off. Enabling it makes NodeMaterial
    // build a second lighting context over the same shared builder.lightsNode:
    // a second scene-light/ambient evaluation per fragment. A stateful model
    // (e.g. PhysicalLightingModel) additionally fails to compile: its named
    // `.toConst` state is emitted in the ray tracer's nested Fn scope, and the
    // second pass references it at fragment top level out of scope.
    //
    // Guard `lights` at the assignment site. Installed as an own accessor on
    // the instance AFTER super() because NodeMaterial's own constructor assigns
    // `this.lights = false`: a class accessor would fire during super(), and a
    // prototype accessor cannot reject `true` without also aborting
    // construction.
    Object.defineProperty(this, "lights", {
      get: () => false,
      set: (value: boolean) => {
        if (value !== false) {
          throw new Error(
            "ImplicitSurfaceNodeMaterial: `lights` must stay false; lighting " +
              "is evaluated per-hit in the ray tracer's Fn (see rt/shading/).",
          );
        }
      },
      configurable: true,
    });
    this.transparent = true;
    this.side = BackSide;
    // The ray tracer writes the built-in depth output at the hit point (see
    // rt/shade.ts finalizeFragment) so overlays/future scene objects occlude
    // correctly.
    this.depthWrite = true;
  }

  setup(builder: NodeBuilder) {
    // Prefer the material's own `lightsNode` (selective lighting, the same
    // precedence NodeMaterial.setupLighting uses); otherwise fall back to the
    // renderer-managed per-scene lights node.
    //
    // NodeBuilder.lightsNode is public at runtime
    // (three/src/nodes/core/NodeBuilder.js:224) but missing from
    // @types/three's NodeBuilder declaration. This directive is a tripwire:
    // if @types/three ever declares the property, there is no error left to
    // suppress, TypeScript reports TS2578 "Unused '@ts-expect-error'
    // directive", and the build fails — forcing removal of this workaround.
    // @ts-expect-error NodeBuilder.lightsNode absent from @types/three
    const lightsNode: LightsNode | null = this.lightsNode ?? builder.lightsNode;
    if (lightsNode === null) {
      throw new Error(
        "ImplicitSurfaceNodeMaterial: builder.lightsNode is null; the material must " +
          "be rendered through a renderer with scene lighting enabled.",
      );
    }

    const surf = buildSurfaceColorNode(this.cfg, lightsNode, builder);
    // Drive the fragment output directly (`fragmentNode`), NOT colorNode /
    // opacityNode: those run NodeMaterial.setupDiffuseColor, which assigns the
    // shared `DiffuseColor` global at fragment top level. A backend that
    // evaluates lighting inside a real WGSL function keeps that global
    // function-local, so the top-level assignment has no declaration to bind
    // to. The `fragmentNode` branch of NodeMaterial.setup skips the diffuse /
    // variant / lighting steps entirely.
    this.fragmentNode = surf;
    return super.setup(builder);
  }
}

/**
 * Fragment-color node for the implicit-surface ray tracer.
 *
 * The single `Fn` body below is the whole shader-construction sequence:
 * per-surface `evalF`/`evalGrad` Fns (`makeEvaluators`), the box-local ray
 * (`buildRay`), the unit-sphere clip recentered about its chord
 * (`recenterRay`), the shared
 * premultiplied compositor (`makeCompositor`), and the nsign-sum union over
 * the K surfaces (`intersect`).
 *
 * Per accepted root the traversal refines the contributing surface, then an
 * unrolled `If(contributor == i)/ElseIf` chain runs ONLY that surface's shade
 * Fn (gradient + material channels + the backend's per-hit lighting) and
 * composites the hit — all inside the branch. This is safe because the shade
 * Fn is a real WGSL function with function-local state (the backend gives it
 * a layout), so it does not depend on fragment-level accumulator scoping.
 *
 * Construction is lazy: nothing emits `.toVar()`/`If`/`Loop` until this `Fn`
 * is invoked (AGENTS.md invariant 3).
 */
function buildSurfaceColorNode<B extends ShadingBackend<any>>(
  cfg: SurfaceConfig<B>,
  lightsNode: LightsNode,
  builder: NodeBuilder,
): Node<"vec4"> {
  const { surfaces, params, zoom, shading } = cfg;

  const evaluators = surfaces.map((s) =>
    makeEvaluators(s.defs, s.ast, s.gradAst, params, zoom),
  );
  const K = surfaces.length;
  const totalDegree = surfaces.reduce((acc, s) => acc + s.degree, 0);

  const surfaceColor = Fn(() => {
    const { nRay, nViewDir } = buildRay(
      cfg.cameraType ?? CameraType.perspective,
    ); // originates at the camera
    // Reparametrize about the unit-sphere chord: the search runs in
    // s ∈ [-h, h] around the chord midpoint (O(1) magnitude, unlike the ray's
    // camera origin), so the DFS interval math, Bernstein sampling, bisection
    // and the recovered hit point stay conditioned however far the camera is.
    const { ray: cRay, h, b, valid } = recenterRay(nRay);
    const prepared = shading.prepare(builder, lightsNode);
    const comp = makeCompositor();
    // Materialize the box-local view direction ONCE, at the common ancestor of
    // the per-surface shade Fns. TSL emits a shared node's var at whichever use
    // builds first; a branch-scoped use would leave the other branches reading
    // an uninitialized var (K-dependent ambient-only surfaces).
    const viewDir = nViewDir.toVar() as unknown as NormalizedVec3Node;

    // One shade Fn per surface: compute the hit gradient, select the front/back
    // material channels, and evaluate the backend's per-hit lighting. Returns
    // the hit's RGBA. Called ONLY for the contributor, inside its dispatch
    // branch; the backend's lighting is a real WGSL function (function-local
    // state), so the call is branch-safe.
    const shadeFns = surfaces.map((s, i) =>
      Fn(([point]: [Vec3Node]) => {
        const gradient = normalizedVec3(evaluators[i].evalGrad(point));
        const isFront = gradient
          .dot(viewDir)
          .greaterThanEqual(0) as Node<"bool">;
        const values = shading.select(
          s.material.front,
          s.material.back,
          isFront,
        );
        return prepared.shadeCore(
          { point, normal: gradient as unknown as Node<"vec3">, viewDir },
          values,
        );
      }),
    );

    const inFrontOfCamera = h.sub(b).greaterThan(float(0.0));
    If(and(valid, inFrontOfCamera), () => {
      // s is the ORIGINAL t shifted by the chord midpoint: t = s − b. Clamp the
      // lower edge so the search stays in front of the camera (t ≥ 0), as the
      // old `l.max(0)` did — a camera inside the sphere would otherwise reach a
      // root behind it.
      const bounds = { l: h.negate().max(b), u: h };
      intersect(
        cRay,
        surfaces.map((s, i) => ({
          desc: { degree: s.degree, nodeType: s.nodeType },
          F: evaluators[i].evalF,
          grad: evaluators[i].evalGrad,
          enabled: s.enabled,
        })),
        bounds,
        (t, contributor) => {
          // Materialize the hit point at the COMMON ANCESTOR of the dispatch
          // branches (shared node — see the viewDir note above).
          const point = cRay.at(t).toVar();
          // Stop flag: declared at the common ancestor, assigned inside the
          // contributor branch (a common-ancestor var, so branch-safe).
          const stop = bool(false).toVar();
          // Contributor dispatch, JS-unrolled over K (invariant 2): each
          // branch runs ONLY that surface's shade Fn and composites the hit.
          // An explicit If/ElseIf chain is used, not TSL `Switch`/`Case` —
          // verified on GPU that `Switch`'s Case bodies do not apply their
          // side-effecting assignments here (`If`/`ElseIf` is the primitive).
          let dispatch: ReturnType<typeof If> | null = null;
          for (let i = 0; i < K; i++) {
            const shadeFn = shadeFns[i];
            const body = () => {
              const hitColor = shadeFn(point);
              stop.assign(comp.composite(point, hitColor));
            };
            const cond = contributor.equal(uint(i));
            dispatch =
              dispatch === null ? If(cond, body) : dispatch.ElseIf(cond, body);
          }
          return stop;
        },
        {
          // tolerance is a box-length in the ORIGINAL ray parameter; scale it
          // into the recentered s-parameter (s spans 2h). Clamp h to avoid a
          // blow-up on a tangent chord (h → 0).
          tolerance: cfg.tolerance.div(h.max(1e-6)),
          maxIterations: cfg.maxIterations,
          maxSteps: defaultMaxSteps(totalDegree, K),
        },
      );
    });
    return finalizeFragment(comp.color, comp.hitDepth);
  });

  return surfaceColor();
}
