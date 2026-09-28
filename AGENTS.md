# AGENTS.md

Guidance for AI coding agents working in this repo. Read `README.md` first for
what the app does. This file records the **non-obvious invariants** that keep
the TSL shader correct and compilable — most bugs here come from violating one
of them.

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
(`type: subject`, e.g. `feat: ...`, `fix: ...`, `chore: ...`). Keep subjects
short and imperative.

## Mental model

Pipeline: **text → AST → TSL node graph** assembled into one fragment color node
(`buildSurfaceColorNode` in `src/surface-node.ts`), attached to a
`MeshBasicNodeMaterial` on a bounding box (`BoxGeometry(2,2,2)`) that proxies
the surface. The ray tracer runs per fragment in **box-local space**: the live
scene camera (a `PerspectiveCamera` driven by `TrackballControls`) is mapped
through `modelWorldMatrixInverse`, and the ray direction comes from the
interpolated `positionLocal` of the box fragment. The expression F and the
unit-sphere clip live in box space, so transforming the box transforms the
surface. Camera state reaches the shader via renderer-synced built-ins
(`cameraPosition`, `cameraWorldMatrix`, `modelWorldMatrix*`) — no manual
uniform copies.

Two change granularities, do not conflate them (`src/main.ts` `rebuild()`):

- **Structural** (equation text, surface add/remove, interpolation node type,
  or bisection `maxIterations`): recompute per-surface degree `Nᵢ`, nodes,
  matrix `Bᵢ`, rebuild the node graph, swap the material. `maxIterations` is
  structural because it is the build-time bound of the bisection's runtime
  `Loop`. K (the surface count) is structural too — the nsign-sum is unrolled
  over K in JS.
- **Value** (parameter slider, zoom, alpha, material, per-surface enable,
  bisection `tolerance`): mutate a persistent uniform only. No rebuild.

## Shader-construction invariants

1. **Degree `Nᵢ` is a build-time constant, per surface.** Everything that
   depends on `Nᵢ` (node sampling, `Bᵢ`-matrix multiply, Bernstein sign count)
   is **unrolled in JavaScript** into straight-line TSL. There are exactly two
   runtime `Loop`s over TSL `Var`s: the DFS interval search
   (`intersect/traverse.ts`) and the bisection refinement
   (`intersect/refine.ts` — `Loop(maxIterations)` with an early `Break()` when
   the bracket is tighter than `tolerance`). When editing the algorithm, keep
   this split — do not introduce runtime loops bounded by `Nᵢ`.
2. **No dynamic array indexing in the shader.** Coefficients live in unrolled
   JS arrays of nodes, not GPU-indexed arrays. This is deliberate (portability
   across WGSL/GLSL). The same applies to the K surfaces: the nsign-sum, the
   contributor dispatch, and the per-surface input fold are all unrolled over
   K in JS (select() chains), never indexed buffers. Do not "simplify" into
   indexed buffers or per-branch dispatches.
3. **Control flow only runs inside the `Fn` body.** `If`, `Loop`, `.toVar()`,
   `.assign()` require an active builder stack. They execute when the material
   compiles, i.e. inside `Fn(() => { ... })` in `surface-node.ts` (which invokes
   the parts from `buildRtParts`). Never call them at module top level.
4. **Premultiplied vs straight alpha.** Layer compositing inside the DFS is
   premultiplied and **front-to-back** (`Compositor.apply` in
   `src/rt/shade.ts`): each hit contributes `α·(1−A_acc)` against the
   accumulated alpha _before_ the hit's own update. `apply` returns the
   traversal stop flag — true once `A_acc ≥
1−ε` (saturated), so opaque materials end the search at the first root
   and translucent ones early-out mid-DFS. The final node converts to straight
   alpha (`rgb / max(a, ε_float)`) because the material uses normal transparent
   blending. Preserve this at the boundary.
5. **Normal ignores the `1/zoom` chain-rule factor** — it is a uniform scale that
   cancels under normalization. `evalGrad` samples the derivative AST at
   `point/zoom` without rescaling. Fine; do not "fix" it.

## Lighting: stock pipeline, driven per-hit via overrideNodes

Lighting uses Three's **stock** pipeline: `lightingContext(lights(sceneLights),
new PhysicalLightingModel())` in `src/rt/shade.ts` (`buildLightsNode`),
evaluated per-hit by `Compositor.apply`. The
stock model runs in **view space** and normally reads per-vertex globals
(`normalView`, `positionViewDirection`) plus the material property nodes
(`diffuseContribution`, `specularColorBlended`, `roughness`) — which the vertex
pipeline bakes and a ray-traced hit cannot use. We inject the per-hit values
with `overrideNodes`, mapping each global to a mutable per-hit var that
`apply` assigns before reading `shade` — geometry AND material alike: the
three material vars are `select()`ed per hit between the front and back sets
(see below). `PhysicalLightingModel` is constructed with all optional features
off (no clearcoat/sheen/…), so `direct()` reads only the overridden globals;
ambient comes from the scene `AmbientLight` via the indirect term.

**One lighting evaluation per fragment, and the per-surface input fold is
value-level (select() chains), never branch-scoped.** The stock lighting
context cannot be evaluated twice per fragment: re-reading `shade` re-emits
its internal accumulator resets, and the second read's `outgoingLight` sums
post-reset (zero) accumulators → black surface (verified in generated WGSL).
Likewise, reading `shade` inside a per-surface dispatch branch
(`If(contributor == i)`) scopes its first emission inside branch 0 and
leaves later branches stale. The traversal (`src/rt/intersect/traverse.ts`)
therefore splits hit processing: the `If(contributor == i)` dispatch does
ONLY the refinement (the refiners are TSL Fns — function-local state,
structurally branch-safe) and each surface's `shade(t, point)` callback —
PURE value math (gradient + front/back material select) evaluated
UNCONDITIONALLY per surface and `select()`ed by the contributor — hands the
folded input to the dispatch-free `onRoot(t, input)` hook
(`src/rt/intersect.ts`), which performs the single `compositor.apply` read
per hit. Do NOT call `evalGrad`/`compileProgram`
inside an `If` branch and assign the result to an outer var: the TSL
builder's var stack is not branch-scoped, so the defs `.toVar()`s the
expression reads either leak (initialized on the path where the branch
took) or misorder against the branch's control flow — the fold goes dark
(exactly the multi-surface lighting regression this fixes). And do NOT
build a second `buildLightsNode` (`lights()` carries renderer-global state;
a second build aliases the first).

**Front/back materials.** `MaterialParams` carries two sets —
`baseColor/metalness/roughness/alpha` (front) and
`backBaseColor/backMetalness/backRoughness/backAlpha` (back). Sides are
gradient-oriented:
front = the side whose outward normal is ∇F; `shade.fold` tests
`sign(worldGrad · viewDir)` on the PRE-flip gradient (`faceForwardNormal`
still orients the lighting normal; only the material pick uses the sign) and
`select`s the corresponding set into the lighting override vars — one PBR
evaluation per hit, not two contexts. The hit's alpha is `select`ed the same
way and feeds the premultiplied compositing weight (`w = α_hit · (1−A_acc)`),
so front and back hits blend with their own opacity. The UI's per-property
"link" toggles (and the "link all" checkbox) implement the old "same
material on back side" use case value-level: they keep the back uniforms
equal to the front values (backup of the pre-link back value restored on
unlink; link state is session-only, not persisted).
Do NOT reintroduce a shader-side collapse flag — the per-hit `select` must
stay a pure gradient-sign test. All uniforms are value-level. The
reference sphere (`renderer.ts`) reads the FRONT set only — back-side params
have no mesh counterpart.

Two shading-contract invariants (verified pixel-for-pixel against a
`MeshStandardNodeMaterial` reference sphere):

- **`lights()` rig must include the scene `AmbientLight`** (`cfg.ambient` via
  `screen.ambient`); else the indirect diffuse term is zero and the surface
  renders darker than a mesh under the same scene.
- **The surface material must set `mat.lights = false`.** The default `true`
  runs a second material-level lighting pass whose AmbientLightNode re-adds
  irradiance into the shared WGSL global — ambient counted twice.

The reference sphere lives behind the "show reference sphere" checkbox (same
`MaterialParams` uniforms, same rig; box shifts to x=−1.4 while shown). At
`zoom = 1` the ray-traced sphere coincides with it (scale 0.97 to avoid
z-fighting with the identical clip sphere) for overlay diffs.

**The override keys must be the SAME node instances the model reads.**
`overrideNodes` matches by node identity (`Node.getShared` →
`builder.context.overrideNodes.get(this)`). Importing a property node from its
source module (`three/src/nodes/core/PropertyNode.js`) yields a _different_
instance than the one bundled into `three/webgpu`'s `PhysicalLightingModel`
(vite pre-bundle chunk split), so the override silently misses and the global
stays a zero-initialized WGSL var → black surface. Import them from the `TSL`
namespace on `three/webgpu` (the canonical instance, absent from
`@types/three` → `as` cast). `normalView`/`positionViewDirection` are safe to
import from `three/tsl` because app and model share that entry's chunk.

Lights are **real `DirectionalLight`s** owned by `renderer.ts`
(`screen.lights`), one per `DEFAULT_LIGHTS` entry; direction = `position →
origin` (target). An `AmbientLight` provides the fill. Positions/colors are
read live by the shader, so mutating them is value-level (no rebuild). The
proxy spheres in `renderer.ts` (`screen.lightMarkers`) share each light's
position and double as gizmo handles: the `TransformControls` in `main.ts`
attaches to a clicked marker when "manipulate lights" is on and writes
`marker.position` into `light.position` on `objectChange`. The gizmo must
never fight `TrackballControls`: `dragging-changed` and the toggle manage
`controls.enabled`.

## Expression language invariants

The AST is a three-level hierarchy (`src/expression/ast.ts`):
`ConstNode` ⊂ `PolyNode` ⊂ `GenNode`. All three are **generic over a userdata
slot** `data` (`GenNode<T>`, default `unknown`): the parser emits
`Expression<SpanData>` where every node's `data.span` holds its half-open
source range `[start, end)` (whitespace excluded, so carets align with the raw
input). The differentiator and constant folder synthesize nodes with **no**
data — always pass userdata through the optional trailing constructor argument,
never mutate existing nodes. `asConst`/`asPoly` narrowing rebuilds the tree but
preserves each node's `data`.

- `parseExpression` returns an `Expression` discriminated union:
  `{type:'constant', node: ConstNode}` (numbers/parameters only — these become
  uniforms at render time), `{type:'polynomial', node: PolyNode}` (contains
  x/y/z, well-defined total degree), or `{type:'general', node: GenNode}`
  (anything else: division by non-constants, functions on x/y/z, `^` with
  non-integer or parameter exponents). `parseExpression` rejects `;`/`=`;
  the app uses `parseProgram` (below).
- **Sub-expressions.** `parseProgram(input)` parses `(name = expr;)* expr` into
  `{ defs, expr }`. Scope is sequential: a body sees earlier defs (emitted as
  `ref` nodes), x/y/z and parameters — never later defs or itself
  (`ReservedName` for x/y/z names, `DuplicateName`, `SelfReference`). A `ref`'s
  category equals its definition body's category; narrowing survives refs
  (bodies are never inlined). Analytic passes — `asConst`/`asPoly`,
  `collectParams`, `polyDegree`, `differentiate` — take an optional trailing
  `Resolve` callback `(name) => body | undefined` and look through refs
  read-only; `evalNumeric` resolves refs too, so `n=6; x^n` keeps the integer
  fast path (polynomial, degree 6). In the shader, `compileProgram(defs,
mains, ctx)` (`compile-tsl.ts`) compiles each def body once per invocation
  into a `.toVar()` in source order and refs read the var — **never substitute
  a def body into a use site** (chains like `a=x+y; b=a*a; c=b*b` would explode
  exponentially). Precondition: `compileProgram` must run inside an active
  `Fn` body (invariant 3); `evalF`/`evalGrad` already do.
- **Shared definitions (multi-surface).** The `#shared-defs` input holds
  `name = expr; …` visible to every row: `rebuild()` parses the shared block
  once (with a dummy `0` main — `parseProgram` requires one) and prepends it
  to each row's source, so shared refs classify and differentiate as part of
  the row's program. Row-local defs are allowed; a collision with a shared
  name errors via the existing `DuplicateName` check. Parameters unify across
  the shared block and all rows into one slider namespace (an identifier
  anywhere is the same parameter). Editing the shared block is structural
  (can shift any surface's degree). Defs compile per surface (each `evalF`/
  `evalGrad` emits the shared bodies once per invocation) — still never
  inlined into use sites.
- **Differentiation is memoized over the def graph** (`differentiateProgram` in
  `differentiate.ts`) — reverse-mode AD applied statically. Each def's
  derivative is built once per spatial variable and shared via a synthesized
  def named `name$d{v}` (`a$dx` for `∂a/∂x`); a `ref a` differentiates to
  `ref a$dx`, a lookup, not an inlined body. `main.ts` appends these
  `derivDefs` after the user defs, so `compileProgram` emits each as one shared
  `.toVar()` and the shader is linear in def count, not exponential. The `$`
  separator can never collide with a user identifier — the tokenizer rejects
  `$` as `UnexpectedChar`. A constant derivative (e.g. `∂/∂x` of a var-free
  def) is the literal `0`, **not** a `ref`: constant def bodies reach
  `compileToTSL`'s ref case (asConst/asPoly preserve refs) with no defs entry
  during `evalF`, so materializing a ref there would throw. The public
  `gradient(node, resolve)` keeps the old inline behaviour for tests; the
  renderer uses `differentiateProgram`.
- Constness/polynomial narrowing happens at parse time via `A.asConst` /
  `A.asPoly`, not by a post-pass. `pow` keeps a non-negative **integer literal**
  fast path (`exp: number`, repeated multiplication — robust for negative
  bases); any other exponent becomes `exp: GenNode` compiled to TSL `pow`
  (undefined for negative bases — documented user caveat).
- A polynomial degree only exists for `PolyNode`s. `polyDegree` (`degree.ts`)
  returns `number | null`; for general expressions `main.ts` falls back to the
  configurable `approxDegree` (default 8). The Bernstein sign count then
  classifies the degree-N **interpolant** of f through the nodes — an
  approximation that can miss narrow features; bisection still refines on the
  true f. Keep this distinction in mind: exact for polynomials, heuristic for
  general expressions.
- Identifiers other than `x`/`y`/`z` are parameters. Multi-letter names are
  parameters too (`xyz` is ONE parameter, not `x*y*z`). There is **no implicit
  multiplication**: juxtaposed factors raise `MissingOperator` — operators must
  always be explicit (`4*a`, `x*y`). An identifier followed by `(` is a call;
  unknown functions are rejected.

### Error reporting

- All failures throw `ParseError` (parser) or `TokenizeError` (tokenizer, a
  subclass) from `src/expression/errors.ts`. Each carries a machine-readable
  `code` from the `ErrorCode` enum plus optional `pos`/`input`; when both are
  present the message embeds a snippet with a caret under the offending
  character. The UI prefixes `[code]` in `#error` — keep display-name mapping
  of codes/token kinds at the UI level, not in the parser.
- Token kinds are the string enum `TokenKind` (`src/expression/tokenizer.ts`),
  not string literals. Tokens carry `start`/`end` offsets into the raw input.

### Adding a function or operator

Touch these files in order; the `sqrt` commit is the reference precedent:
`ast.ts` (node kind + `collectParams` + `asConst`/`asPoly` — on every node
category the construct can appear in) → `parser.ts` (parse + numeric fold +
parse-time narrowing) → `degree.ts` (`polyDegree` — return null if the
construct is not a polynomial in x/y/z) → `differentiate.ts` (symbolic
derivative; for a function add its derivative to `FUNCDERIV` — remember the
normal needs it) → `compile-tsl.ts` (emit TSL). Then add CPU cases to
`test/algorithm.test.mjs`.

## Verification workflow

- **Pure logic** (parser, degree, differentiation, interpolation matrices):
  `npm test`. Fast, no GPU. Extend it when you change that logic.
- **Root finder** (end-to-end intersection): `npm run test:gpu`. Runs the
  production TSL implementation on a real GPU via puppeteer headless Chrome +
  compute-shader readback (`test/gpu/`); cases are declared in
  `test/gpu/cases.mjs` and shared between the browser page and the node-side
  assertions. Slower (shader compilation per degree) but catches shader errors
  `npm test` cannot.
- **TSL graph** (the full app shader): verify in a browser: `npm run dev`,
  then load the page. The app sets `document.documentElement.dataset.status`
  to `rendered` after a forced initial render, or `error: <message>` on
  failure; `#error` shows parser errors. This is the hook to use with a
  headless/automated browser (e.g. chrome-devtools). Check the console for
  `error`/`warn` too.
- `npm run build` runs `tsc --noEmit` then Vite.

## Gotchas

- **Rendering is on-demand and goes through the AA RenderPipeline.**
  `renderPipeline.render()` (`screen.renderPipeline`, built in
  `src/renderer.ts`) only runs when the `RendererBase` dirty flag is set
  (`requestRender()`). The loop itself lives on `RendererBase`:
  `startRenderLoop()` installs it, `stopRenderLoop()` removes it, and the
  public `tick`/`beforeRender`/`afterRender` events let any layer attach
  per-frame and per-render work. `RendererBase` extends an EventEmitter
  (`eventemitter3`) typed by `typed-emitter`; the event map is the `type`
  `RendererEvents` (a `type`, not an `interface` — interfaces lack the implicit
  index signature the `EventMap` constraint needs). Subclasses widen it through
  the generic, e.g. `class BasicRenderer extends RendererBase<RendererEvents &
{ zoom: (z: number) => void }>`. Never call `renderer.render(scene,
camera)` for on-screen output — the pipeline owns the final quad pass; a
  direct renderer call bypasses AA and double-applies tone mapping state.
  The UI dropdown (`#antialias`) offers three AA modes, one output chain
  each (`aaChains` in `renderer-base.ts`): **off** (raw
  `renderOutput(scenePass)`), **FXAA** (`fxaa(renderOutput(scenePass))`,
  ~1× scene cost, the default), **SSAA** (`renderOutput(ssaaNode)`,
  `sampleLevel` from the UI slider — 2^level samples rendered
  synchronously inside the single pipeline render). AA state is a single
  immutable `AAOptions` (`{mode}` or `{mode: ssaa, level}`): `getAA()` returns
  a copy, `setAA(options)` is value-level (an outputNode swap on mode change /
  a `sampleLevel` write on level change, read per render in `updateBefore`).
  The UI change handlers call `setAA`; the render loop does not. `setCamera`
  is value-level too: the AA pass nodes read their `camera` reference per
  frame (`updateBefore`), so swapping the camera writes the two pass-node
  camera refs — `buildAAPasses` runs once and never rebuilds on a camera
  change. All chains end
  in `renderOutput` and the pipeline keeps `outputColorTransform = false`
  because FXAA requires sRGB input — do not "fix" that asymmetry.
  `capture` (shared `RendererBase` in `renderer-base.ts`) applies the requested
  `AAOptions` (the app defaults it to SSAA level `SSAA_SAMPLE_LEVEL_CAPTURE`,
  4 → 16 samples), then restores the prior options. The SSAA chain uses stock `ssaaPass()` with `unbiased` disabled (its
  unequal per-sample weights fatten sub-pixel highlights).
  `antialias` on the WebGPURenderer is **off**: MSAA only smooths triangle
  edges, never the ray-traced surface, and its 4× depth buffer breaks
  `SSAAPassNode`'s internal 1×→4× depth `copyTextureToTexture` (WebGPU
  validation error). Overlays/markers get AA'd by the pipeline anyway. Do
  not re-enable it.
  The animation loop lives on `RendererBase` (`startRenderLoop` /
  `stopRenderLoop`); `requestRender()` sets the dirty flag. The `tick` event
  fires every tick regardless of the flag, so `controls.update()` keeps
  advancing TrackballControls damping (which only moves inside `update()`); the
  pipeline renders only when dirty, so idle ticks cost a few vector ops and
  zero GPU.
  **Every new site that mutates visible state (uniforms, scene visibility,
  camera, gizmo) must call `requestRender()` or the canvas goes stale.**
  `beforeRender`/`afterRender` bracket only real renders (the app uses them
  for `stats.begin()/end()` and the `rendered` status), so the FPS meter reads
  ~0 at idle. The `benchmark` checkbox forces a frame each tick by
  re-requesting. The gizmo hover highlight dispatches no event, so a
  `pointermove` listener requests renders while manipulate-lights mode is on.
  `BasicRenderer` subscribes `#onFrame` to `tick`; the app subscribes in
  `main.ts` (which owns `TrackballControls` and `stats`).
- Types come from `@types/three` (devDependency, pinned `~0.185.x` to match
  the `three` runtime version). TSL nodes are phantom-typed: `Node<"float">`,
  `Node<"vec3">`, etc. (`three/src/nodes/core/Node.js` — `Node` is not
  re-exported from `three/tsl`). Known upstream gaps, worked around with
  documented casts in `src/rt/shade.ts`: the material property nodes
  (`diffuseContribution`, `specularColorBlended`) are absent from
  `@types/three`'s `three/webgpu` `TSL` namespace typing — destructured via an
  `as unknown as { … }` cast (see the Lighting section for _why_ the `TSL`
  namespace and not the source module). Also avoid
  `vec3(colorNode)` (no overload for `Node<"color">`); use the `.rgb` swizzle.
  If `@types/three` changes, re-run `npm run typecheck` — these casts may
  become unnecessary or new gaps may appear.
- **The basic renderer API intentionally exposes three.js `Color`/`Quaternion`.**
  `BasicRenderer`/`BasicUI` (`src/basic/`) do not hide the three types: options
  and getters/setters take/return `Color` and `Quaternion` directly. Opacity is
  a separate setter from color (`setPositiveColor` + `setOpacity`, not a packed
  RGBA). Consumers use `cssToColor`/`colorToCss` (`src/basic/utils.ts`,
  re-exported from `src/basic/index.ts`) so they can treat the types as opaque.
  Do not reintroduce tuple wrappers (`RGBA`, `Quaternion4`) or a "three-free"
  façade.
- TSL nodes are immutable graph expressions; state changes go through `.toVar()`
  - `.assign()`/`.addAssign()`.
- Use `render()` with awaited `renderer.init()`, not the deprecated
  `renderAsync()`.
- The **intersector** (`src/rt/`) is the single source of
  truth for the intersection algorithm: unit-sphere clip (`clip.ts`), `nsign`
  (`intersect/isolate.ts`), `bisectf` (`intersect/refine.ts`), the
  `gets`/`next` heap helpers and the DFS (`intersect/traverse.ts`), composed
  by `intersect.ts` (`makeIntersector`, unrolled TSL emission, runs inside
  the caller's `Fn` body, fragment or compute context alike). Multi-surface
  rendering uses the nsign-SUM over the K surfaces (ADR-0001), wired as one
  `{boundRoots, refine}` RootFinder per surface passed to
  `traverseIntervals` (concept names; nsign and bisection are the concrete
  implementations): each DFS
  interval computes `cnt = Σᵢ boundRootsᵢ(a,b)` plus the last-positive
  contributor index, all unrolled over K inside the DFS. `cnt == 1` refines
  the contributing surface
  through an unrolled `If(contributor == i)` dispatch, then folds the
  per-surface `shade(t, point)` inputs (pure value math, evaluated
  unconditionally per surface — never branch-scoped, see the lighting
  invariant above) by `select()`ing on the contributor and hands the folded
  input to the dispatch-free `onRoot(t, input)` hook, which consumes
  the hit. Overlapping/tangent roots at
  sub-tolerance width resolve in reverse surface order (last contributor
  wins — accepted v1 limitation). There is no CPU
  adapter: end-to-end root-finding is
  tested on the GPU (`npm run test:gpu`,
  `test/gpu/` — vite + puppeteer headless Chrome, compute dispatch +
  buffer readback; cases live in `test/gpu/cases.mjs`, including multi-surface
  cases asserting root order and per-surface attribution). When editing the
  algorithm, keep the `id/s - 1` interval offsets intact — they are easy to
  drop and hard to see — and extend `cases.mjs`.
- `surface-node.ts` is orchestration only: it builds the parts via
  `buildRtParts` (`rt/parts.ts` — one factory per artifact: `buildRay`
  (`rt/ray.ts`), `makeEvaluators` (`rt/evaluator.ts`, per-surface Fᵢ/∇Fᵢ as
  shared TSL `Fn()`s), `clipToUnitSphere` (`rt/clip.ts`), per-surface
  `shade.fold` + the shared `Compositor` (`rt/shade.ts`), and
  `makeIntersector` (`rt/intersect.ts`)) and calls
  `parts.intersectAll(ray, {bounds})` — the pre-wired pipeline: traversal is
  front-to-back, per-surface `shade.fold`s are `select()`ed by the
  contributor into one input, and `onRoot` runs the single lighting
  evaluation per hit (premultiplied
  compositing, normals and view direction mapped to world space via
  `modelWorldMatrix.toMat3()`); a hit's stop flag (true once opacity
  saturates) ends the search early.
- Camera interaction is `TrackballControls` on the scene `PerspectiveCamera`
  (fov 90°, initial distance 2.2, matching the old pinhole model). Shading
  assumes the box transform is rigid (rotation/translation/uniform scale) so
  direction normals survive `mat3(modelWorldMatrix)` + normalize; a
  non-uniform box scale would need the inverse-transpose normal matrix.
  **`BasicRenderer` differs (only it, not `ScreenRenderer`):** its
  `TrackballControls` drives a parentless interaction camera and writes
  `mesh.quaternion` (the surface rotates); the render camera and the
  world-fixed light rig stay put, so fov/dolly never move the rig. Its light
  rig sits at a fixed world radius around the proxy — do not anchor it to the
  camera.

## Agent skills

### Issue tracker

Issues live as markdown files under `.scratch/<feature>/` in this repo. See `docs/agents/issue-tracker.md`.

### Temporary files

- Agents must put all temporary files in a project-local `.tmp/` folder.
- Create a new subfolder under `.tmp/` for each macro-task (use a short descriptive name or timestamp).
- When a task completes, ask the user whether the task's subfolder should be deleted.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), recorded as `Status:` lines in issue files. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` at the repo root plus `docs/adr/`. See `docs/agents/domain.md`.
