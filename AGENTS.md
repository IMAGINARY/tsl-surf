# AGENTS.md

Guidance for AI coding agents working in this repo. Read `README.md` first for
what the app does. This file records the **non-obvious invariants** that keep
the TSL shader correct and compilable — most bugs here come from violating one
of them.

## Mental model

Pipeline: **text → AST → TSL node graph** assembled into one fragment color node
(`buildSurfaceColorNode` in `src/surface-node.ts`), attached to a
`MeshBasicNodeMaterial` on a full-screen quad. The ray tracer runs per fragment.
The Three.js camera is inert; ray orientation comes from a `mat3` uniform.

Two change granularities, do not conflate them (`src/main.ts` `rebuild()`):
- **Structural** (equation text or interpolation node type): recompute degree
  `N`, nodes, matrix `B`, rebuild the node graph, swap the material.
- **Value** (parameter slider, zoom, alpha, material): mutate a persistent
  uniform only. No rebuild.

## Shader-construction invariants

1. **Degree `N` is a build-time constant.** Everything that depends on `N`
   (node sampling, `B`-matrix multiply, Bernstein sign count, bisection) is
   **unrolled in JavaScript** into straight-line TSL. Only the DFS interval
   search is a runtime `Loop` over TSL `Var`s. When editing the algorithm, keep
   this split — do not introduce runtime loops bounded by `N`.
2. **No dynamic array indexing in the shader.** Coefficients live in unrolled
   JS arrays of nodes, not GPU-indexed arrays. This is deliberate (portability
   across WGSL/GLSL). Do not "simplify" into indexed buffers.
3. **Control flow only runs inside the `Fn` body.** `If`, `Loop`, `.toVar()`,
   `.assign()` require an active builder stack. They execute when the material
   compiles, i.e. inside the `Fn(() => { ... })` in `surface-node.ts`. Never call
   them at module top level.
4. **Premultiplied vs straight alpha.** Layer compositing inside the DFS is
   premultiplied (`updateColor`). The final node converts to straight alpha
   (`rgb / max(a, ε)`) because the material uses normal transparent blending.
   Preserve this at the boundary.
5. **Normal ignores the `1/zoom` chain-rule factor** — it is a uniform scale that
   cancels under normalization. `evalGrad` samples the derivative AST at
   `point/zoom` without rescaling. Fine; do not "fix" it.

## Lighting: why we reuse functions, not the pipeline

We call Three's low-level BSDF nodes (`BRDF_Lambert`, `F_Schlick`, `D_GGX`,
`V_GGX_SmithCorrelated`) directly in `src/shading/brdf.ts`, feeding our own
normal, ray-based view direction and light list. We do **not** use the stock
lights/`LightingModel` pipeline, because `positionView` is baked as a
vertex-stage varying (`three/src/nodes/accessors/Position.js`) and cannot carry a
per-fragment ray-traced hit point. `material.normalNode` *does* flow into
`normalView`, but point/spot attenuation and specular view direction would be
wrong. Keep lighting in our own loop.

## Expression language invariants

The AST must stay a **polynomial in x, y, z with a well-defined total degree**
(`src/expression/degree.ts` feeds the whole intersection algorithm). Enforced by
the parser/validator:
- `parseExpression` returns an `Expression` discriminated union:
  `{type:'constant', node: ConstNode}` (numbers/parameters only — these become
  uniforms at render time) or `{type:'polynomial', node: PolyNode}` (contains
  x/y/z). `ConstNode` ⊂ `PolyNode`; constness of division denominators, `^`
  exponent bases and function arguments is enforced at parse time via
  `A.asConst` narrowing, not by a post-pass.
- Division only by space-constant subtrees; `^` exponents are non-negative
  integer literals; functions only on space-constant arguments; unknown
  functions rejected.
- Identifiers other than `x`/`y`/`z` are parameters. Multi-letter names are
  parameters too (e.g. `sin(a)` parses as parameter `sin` times `a`) — this is
  intentional, not a bug.

### Adding a function or operator

Touch these files in order; the `sqrt` commit is the reference precedent:
`ast.ts` (node kind + `collectParams` + `asConst` — on both `ConstNode` and
`PolyNode` if the construct can be non-constant) → `parser.ts` (parse +
numeric fold + parse-time constness check) → `degree.ts` → `differentiate.ts`
(symbolic derivative — remember the normal needs it) → `compile-tsl.ts` (emit
TSL). Then add CPU cases to `test/algorithm.test.mjs`. If a construct is not a
polynomial in x/y/z, reject it in the parser instead of trying to support it.

## Verification workflow

- **Pure logic** (parser, degree, differentiation, interpolation matrices, a CPU
  replica of the intersection): `npm test`. Fast, no GPU. Extend it when you
  change that logic.
- **TSL graph** only truly compiles on a GPU. `npm test` cannot catch shader
  errors. Verify in a browser: `npm run dev`, then load the page. The app sets
  `document.documentElement.dataset.status` to `rendered` after a forced initial
  render, or `error: <message>` on failure; `#error` shows parser errors. This
  is the hook to use with a headless/automated browser (e.g. chrome-devtools).
  Check the console for `error`/`warn` too.
- `npm run build` runs `tsc --noEmit` then Vite.

## Gotchas

- `three`, `three/tsl`, `three/webgpu` are typed as `any` via
  `src/three-shims.d.ts`; TSL is dynamically typed here on purpose. Do not add
  `@types/three` expecting real TSL types.
- TSL nodes are immutable graph expressions; state changes go through `.toVar()`
  + `.assign()`/`.addAssign()`.
- Use `render()` with awaited `renderer.init()`, not the deprecated
  `renderAsync()`.
- `surface-node.ts` is the single source of truth for the intersection
  algorithm: ray, unit-sphere clip, `nsign`, `bisectf`, the `gets`/`next` heap
  helpers, and `computeColor`. Keep the helper names/structure intact so the DFS
  stays legible.
