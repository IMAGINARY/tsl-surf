import { NodeMaterial, BackSide } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { Fn, If, and, float, struct, uint, vec3, vec4 } from "three/tsl";
import type { DefinitionTSL, TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import type { NodeType } from "./algorithm/interpolation";
import {
  buildRay,
  clipToUnitSphere,
  defaultMaxSteps,
  finalizeFragment,
  intersect,
  makeCompositor,
  makeEvaluators,
  normalizedVec3,
  type ChannelSpec,
  type ChannelValues,
  type HitShadingInputs,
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
  /** Injected shading backend: owns the lighting model + material specifics. */
  shading: B;
}

/**
 * Struct member read (`Node.prototype.get`) — untyped in @types/three, so
 * reached through a documented cast (same gap family as the lighting nodes).
 */
function member(node: unknown, name: string): TSLNode {
  return (node as { get(name: string): TSLNode }).get(name);
}


/**
 * The ray-traced implicit-surface material. A dedicated `NodeMaterial`
 * subclass rather than a repurposed `MeshBasicNodeMaterial`: the fragment
 * output is entirely procedural (the ray tracer), so the material owns the
 * transparent / back-side / depth-write contract.
 *
 * Lighting is NOT delegated to the stock material-level pass. The ray tracer
 * evaluates the injected `ShadingBackend` per ray hit inside its own `Fn`
 * (see `rt/shading/`), so the material-level lighting pass is disabled
 * (`lights = false`). The lights themselves come from the material's own
 * `lightsNode` when set (selective lighting), otherwise the renderer-managed
 * per-scene `LightsNode` (`builder.lightsNode`), read once in `setup` — the
 * same node stock lit materials consume, so the surface is lit by whatever is
 * in the scene with no explicit light list.
 *
 * This file is also the assembly point: `setup` wires the ray tracer parts
 * (built inline by `buildSurfaceColorNode`) into the final fragment color:
 *
 *   ray (box-local, from the live camera) → clip (unit sphere) → intersect
 *   (nsign-sum union, ADR-0001; per-hit fold + ONE held shading evaluation)
 *   → depth write + premultiplied → straight alpha for the material's normal
 *   blending.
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
    // a second scene-light/ambient evaluation per fragment (AGENTS.md: one
    // lighting read per fragment). A stateful model (e.g. PhysicalLightingModel)
    // additionally fails to compile: its named `.toConst` state is emitted in
    // the ray tracer's nested Fn scope, and the second pass references it at
    // fragment top level out of scope (unresolved WGSL value).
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
 * (`buildRay`), the unit-sphere clip (`clipToUnitSphere`), the shared
 * premultiplied compositor with its ONE injected shading evaluation
 * (`makeCompositor` over `shading.prepare`), and the nsign-sum union over the
 * K surfaces (`intersect`).
 *
 * Per accepted root the traversal refines the contributing surface
 * (branch-local dispatch), then an unrolled `If(contributor == i)/ElseIf`
 * chain resolves the backend's channel values (only the contributor's
 * struct-returning shade Fn runs), and ONE `compositor.apply` — outside that
 * dispatch — reads the shared shading, composites the hit, and returns the
 * opacity-saturation stop flag. The shading context is read exactly once per
 * hit, always outside the contributor dispatch (see AGENTS.md).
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
  const channels = shading.channels;

  const evaluators = surfaces.map((s) =>
    makeEvaluators(s.defs, s.ast, s.gradAst, params, zoom),
  );
  const K = surfaces.length;
  const totalDegree = surfaces.reduce((acc, s) => acc + s.degree, 0);

  // The per-hit struct carries the unit gradient plus the backend's material
  // channels (JS-built from the backend's channel specs — invariant 2: no
  // dynamic indexing, no hardcoded channel set).
  const channelFields: Record<string, ChannelSpec["type"]> = {};
  for (const c of channels) channelFields[c.name] = c.type;
  const ShadeStruct = struct({ gradient: "vec3", ...channelFields });

  /**
   * Per-surface shade values at a box-local hit point: the unit gradient plus
   * the backend's front/back-selected material channels. Wrapped in one
   * struct-returning Fn per surface (`shadeFns`) and called only for the
   * contributor, inside its dispatch branch. `viewDir` is the materialized
   * box-local view direction (its `.toVar()` must live at the common ancestor
   * of the dispatch branches — see there).
   */
  const shadeAt = (i: number, point: Vec3Node, viewDir: NormalizedVec3Node) => {
    const gradient = normalizedVec3(evaluators[i].evalGrad(point));
    const isFront = gradient.dot(viewDir).greaterThanEqual(0) as Node<"bool">;
    return {
      gradient,
      values: shading.select(
        surfaces[i].material.front,
        surfaces[i].material.back,
        isFront,
      ),
    };
  };

  const surfaceColor = Fn(() => {
    const { nRay, nViewDir } = buildRay(); // originates at the camera
    const { l, u, valid } = clipToUnitSphere(nRay);
    const prepared = shading.prepare(builder, lightsNode);
    const comp = makeCompositor(prepared);
    // Materialize the box-local view direction ONCE, at the common ancestor of
    // the per-surface shade dispatch branches. TSL emits a shared node's var at
    // whichever use builds first; if that use is inside a dispatch branch, the
    // out-of-branch use (the backend's normal orientation) reads an
    // uninitialized var — the affected surface's normal collapses to zero and
    // it renders ambient-only (K-dependent). Same for `point` in onRoot.
    const viewDir = nViewDir.toVar() as unknown as NormalizedVec3Node;

    // One struct-returning shade Fn per surface, built here so it closes over
    // the materialized `viewDir`. Called ONLY for the contributor, inside its
    // dispatch branch (Fns are structurally branch-safe: function-local state,
    // like the bisector).
    const shadeFns = surfaces.map((_, i) =>
      Fn(([point]: [Vec3Node]) => {
        const v = shadeAt(i, point, viewDir);
        return ShadeStruct(
          v.gradient,
          ...channels.map((c) => v.values[c.name]),
        );
      }),
    );

    const inFrontOfCamera = u.greaterThan(float(0.0));
    If(and(valid, inFrontOfCamera), () => {
      const bounds = { l: l.max(float(0.0)), u };
      intersect(
        nRay,
        surfaces.map((s, i) => ({
          desc: { degree: s.degree, nodeType: s.nodeType },
          F: evaluators[i].evalF,
          enabled: s.enabled,
        })),
        bounds,
        // The intersector reports (t, contributor); the contributor dispatch
        // and the single shading read live here (caller side).
        (t, contributor) => {
          // Materialize the hit point at the COMMON ANCESTOR of the dispatch
          // branches (shared node — see the viewDir note above).
          const point = nRay.at(t).toVar();
          // Shared per-hit inputs: assigned inside the contributing surface's
          // branch, read branch-free afterwards.
          const gradient = vec3(0).toVar();
          const channelVars: ChannelValues = {};
          for (const c of channels) {
            channelVars[c.name] =
              c.type === "float"
                ? float(0).toVar()
                : c.type === "vec4"
                  ? vec4(0).toVar()
                  : vec3(0).toVar();
          }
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
              for (const c of channels)
                channelVars[c.name].assign(member(v, c.name));
            };
            const cond = contributor.equal(uint(i));
            dispatch =
              dispatch === null ? If(cond, body) : dispatch.ElseIf(cond, body);
          }
          // The single shading read stays OUTSIDE the dispatch: a
          // branch-scoped read would leave later branches with stale
          // accumulators (see AGENTS.md).
          const inputs: HitShadingInputs = {
            point,
            normal: gradient as unknown as Node<"vec3">,
            viewDir,
          };
          return comp.apply(inputs, channelVars);
        },
        {
          tolerance: cfg.tolerance,
          maxIterations: cfg.maxIterations,
          maxSteps: defaultMaxSteps(totalDegree, K),
        },
      );
    });
    return finalizeFragment(comp.color, comp.hitDepth);
  });

  return surfaceColor();
}
