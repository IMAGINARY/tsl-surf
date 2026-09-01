# CONTEXT.md

Domain vocabulary for tsl-surfer. Use these terms in code, docs, and review.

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
