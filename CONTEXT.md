# CONTEXT.md

Domain vocabulary for tsl-surf. Use these terms in code, docs, and review.

## Terms

- **expression** — the user's implicit-surface formula text, parsed to an AST
  classified as _constant_, _polynomial_, or _general_ (`src/expression/`).
- **interpolation** — the degree-N Bernstein setup (nodes `li`, matrix `B`,
  clip matrix `B3`) computed per structural rebuild (`src/algorithm/`).
- **intersection finder** — the module that, given a ray and the scalar field
  F, finds roots of F(ray(t)) = 0 inside the unit-sphere clip: robust
  sphere-clip (perpendicular-foot discriminant; the app then searches a
  chord-recentered parameter, `recenterRay`) → Bernstein sign count →
  bisection → heap-index DFS (`src/rt/`). The only consumer is the TSL shader
  path. It is root-finding
  only — shading lives in the caller (`buildSurfaceColorNode`'s `onRoot`,
  `src/implicit-surface-node-material.ts`).
  Interface: `intersect(surfaces, bounds, onRoot, {tolerance, maxIterations,
maxSteps})` — front-to-back (all arguments mandatory; `defaultMaxSteps`
  supplies the tuned cap, `bounds` is the required resolved `{l, u}`
  interval). The caller resolves the unit-sphere clip and gates the call on
  its `valid` flag; `onRoot(t, contributor)` receives each accepted root and
  the contributing surface index (`int`), and returns a stop flag (truthy
  ends traversal).
- **shading** — per-hit normal orientation, PBR lighting, and front-to-back
  premultiplied over-compositing with opacity-saturation early-out
  (`src/rt/shade.ts`), driven by the caller's contributor dispatch
  (`buildSurfaceColorNode`'s `onRoot`, `src/implicit-surface-node-material.ts`).
- **proxy geometry** — the bounding box (`BoxGeometry(2,2,2)`) the surface
  material renders on. It is the rasterization mask and the transform handle:
  the ray tracer runs in box-local space, so transforming the box transforms
  the surface.
- **box space** — the coordinate system of the expression F and the
  unit-sphere clip: the box's local frame. Rays are built per fragment from
  the live scene camera mapped through `modelWorldMatrixInverse`.
- **light rig** — three world-space scene lights of mixed kinds (a
  `RectAreaLight` key, a `PointLight` fill, a `DirectionalLight` rim); their
  transforms are the real Three light objects and are editable at runtime via
  the TransformControls gizmo on the markers (value change: move any marker,
  rotate the rect-area slab).
- **surface rotation (BasicRenderer only)** — `mesh.quaternion` is the
  surface's world rotation. A parentless interaction camera drives
  `TrackballControls`; dragging rotates the box, so the world-fixed light rig
  sweeps across the surface and fov changes never move the rig. The render
  camera stays fixed. `ScreenRenderer` is unchanged: `TrackballControls` orbits
  its render camera, and the box is not rotated.
- **field scale** — the `zoom` uniform: scales F sampling (`F(point/zoom)`),
  i.e. grows/shrinks the surface. Distinct from camera dolly (moves the eye)
  and from box scale (object transform).
- **structural change** — expression text or interpolation node type changed;
  requires a full rebuild of the node graph and material.
- **value change** — parameter slider, zoom, opacity, material tweak, light
  direction; mutates a persistent uniform only, no rebuild.

## Multi-surface terms

- **surface list** — the K implicit surfaces `F₁…F_K` the scene renders as a
  union, each with its own expression and material. K is a build-time constant
  per rebuild (adding/removing a surface is a structural change); there is no
  cap.
- **shared definitions** — the single `name = expr; …` block parsed once and
  visible to every surface's main expression (sequential scope, refs). Together
  with the global parameter namespace it forms one program scope above the
  surface list. Editing it is a structural change (it can shift any surface's
  degree).
- **active row** — the currently selected surface in the list. Preset picks and
  the reference-sphere material bind target it.
- **root finder** — one surface's interval triple `{boundRoots, derivSign,
  refine}` passed to `traverseIntervals` (`src/rt/intersect/traverse.ts`):
  `boundRoots(a,b)` bounds the root count on an interval (the zero-skipping
  Bernstein sign count, `nsign.ts`; its parity bounds the root count with
  multiplicity), `derivSign(a,b)` reports whether `p' = ∇F·ray.dir`
  changes sign (the even-multiplicity test, evaluated from the direct
  gradient), `refine(a,b)` converges a bracketed root (bisection, `refine.ts`,
  a TSL Fn). All K-unrolled in JS — no dynamic indexing.
- **nsign-sum** — the multi-surface classification (ADR-0001): each DFS
  interval computes `cnt = Σᵢ boundRootsᵢ(a,b)` over the K surfaces plus the
  last-positive contributor index. `cnt == 0` prunes the subtree, `cnt == 1`
  refines the contributing surface; a count > 1 means a multiple root or
  several roots, so the interval subdivides to the terminal width
  (`tolerance`) and then classifies (ADR-0002).
- **multiplicity classification** (ADR-0002) — a root of multiplicity m gives
  `cnt == m` on every interval holding it, so it never reaches `cnt == 1`. At
  the terminal width: a single contributor with an odd count is an
  odd-multiplicity root, a single contributor with an even count and
  `derivSign` true is an even-multiplicity (touching) root, and an even count
  with no `p'` sign change is a positive dip (pruned). A multiple root is
  emitted on the viewer-facing side of the terminal interval (half a terminal
  step before the near endpoint), not at the root: `∇F = m·G^{m-1}·∇G` vanishes
  on the surface, so the normal is undefined at the root and its sign is
  numerical noise there.
- **contributor** — the last surface index whose per-interval count was
  positive. On `cnt == 1` it unambiguously picks the surface to refine and
  shade; overlapping/tangent roots at sub-tolerance width resolve in reverse
  surface order (last contributor wins — accepted v1 limitation).
- **front-to-back order** — falls out of the heap-index DFS: intervals are
  visited near-to-far and the nsign-sum never reorders them, so transparent
  compositing needs no merge or sort step.
- **per-degree unrolling** — each surface's `boundRoots` is emitted with its
  own Nᵢ/nodes/B matrix (build-time constants), so surfaces of different
  degrees (including per-surface `approxDegree` fallbacks) sum without
  interaction.
