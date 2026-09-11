# CONTEXT.md

Domain vocabulary for tsl-surf. Use these terms in code, docs, and review.

## Terms

- **expression** — the user's implicit-surface formula text, parsed to an AST
  classified as _constant_, _polynomial_, or _general_ (`src/expression/`).
- **interpolation** — the degree-N Bernstein setup (nodes `li`, matrix `B`,
  clip matrix `B3`) computed per structural rebuild (`src/algorithm/`).
- **intersection finder** — the module that, given a ray and the scalar field
  F, finds roots of F(ray(t)) = 0 inside the unit-sphere clip: sphere-clip
  discriminant → Bernstein sign count → bisection → heap-index DFS
  (`src/rt/`). The only consumer is the TSL shader path.
  Interface: `buildRootFinder({degree, nodes, B, B3, vec3}) → finder`;
  `finder.find(ray, F, {bounds?}, onHit)` — front-to-back; `onHit` returns a
  stop flag (truthy ends traversal).
- **shading** — per-hit normal orientation, PBR lighting, and front-to-back
  premultiplied over-compositing with opacity-saturation early-out
  (`src/rt/shade.ts`, `onHit`).
- **proxy geometry** — the bounding box (`BoxGeometry(2,2,2)`) the surface
  material renders on. It is the rasterization mask and the transform handle:
  the ray tracer runs in box-local space, so transforming the box transforms
  the surface.
- **box space** — the coordinate system of the expression F and the
  unit-sphere clip: the box's local frame. Rays are built per fragment from
  the live scene camera mapped through `modelWorldMatrixInverse`.
- **light rig** — three world-space directional lights; directions live in
  persistent `lightDirUniforms` and are editable at runtime via the
  TransformControls gizmo on the proxy-sphere markers (value change).
- **field scale** — the `zoom` uniform: scales F sampling (`F(point/zoom)`),
  i.e. grows/shrinks the surface. Distinct from camera dolly (moves the eye)
  and from box scale (object transform).
- **structural change** — expression text or interpolation node type changed;
  requires a full rebuild of the node graph and material.
- **value change** — parameter slider, zoom, alpha, material tweak, light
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
- **cursor** — a surface's position in the binary interval tree of the clipped
  ray segment `[l,u]`: a heap index plus that surface's state. Each surface
  walks its own cursor independently.
- **root budget** — a surface's Bernstein sign count on its current interval,
  an upper bound on roots there. When it reads 0 the surface prunes that
  subtree (never re-searched); this is the per-surface empty-region skip.
- **isolate phase** — a cursor's first phase: subdivide by sign count while the
  count is > 1, prune on 0. Pays N+1 samples per node.
- **refine phase** — a cursor's second phase, entered the instant its count
  reads exactly 1 (a genuine bracket): classical bisection, one midpoint sample
  per level, against the reference sign frozen at the flip. Cheaper than
  re-running the sign count down the bracket.
- **front-most scheduler** — the driver that descends the smallest-left-edge
  unresolved interval across all surfaces, so hits are emitted in global
  front-to-back order structurally (subdivision disambiguates overlapping
  roots) rather than by post-sorting. Fires `onHit` when a bracket is narrower
  than `tolerance`; on sub-tolerance width with several surfaces still
  participating (tangency/crossing) it emits all of them in surface order.
- **evaluator factory** — the per-degree cache `N → (Fray) → nsign` that builds
  the Bernstein sign-count subgraph once per distinct degree and shares it
  across same-degree surfaces (degree-dependent work stays unrolled in JS).
