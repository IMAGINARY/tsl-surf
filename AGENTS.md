# AGENTS.md

Guidance for AI coding agents working in this repo. Read `README.md` first for
what the app does. This file records the **non-obvious invariants** that keep
the TSL shader correct and compilable — most bugs here come from violating one
of them.

## Commits

Committing involves two agent skills: `conventional-commits` for the message
shape and style, and `commit-assisted-by` to append the `Assisted-by:` trailer.

Merge commits use the special type `merge`, with the subject
`merge: <source-branch> into <target-branch>`, e.g. `merge: feature/x into main`.

## Mental model

Pipeline: **text → AST → TSL node graph** assembled into one fragment color node
(`buildSurfaceColorNode` in `src/implicit-surface-node-material.ts`) by
`ImplicitSurfaceNodeMaterial.setup`, attached to the material on a bounding box
(`BoxGeometry(2,2,2)`) that proxies
the surface. The ray tracer runs per fragment in **box-local space**: the live
scene camera (a `PerspectiveCamera` driven by `TrackballControls`) is mapped
through `modelWorldMatrixInverse`, and the ray direction comes from the
interpolated `positionLocal` of the box fragment. The expression F and the
unit-sphere clip live in box space, so transforming the box transforms the
surface. Camera state reaches the shader via renderer-synced built-ins
(`cameraPosition`, `cameraWorldMatrix`, `modelWorldMatrix*`) — no manual
uniform copies.

Two change granularities, do not conflate them (`src/main.ts` `rebuild()`):

- **Structural** (equation text, surface add/remove, interpolation node type):
  recompute per-surface degree `Nᵢ`, nodes, matrix `Bᵢ`, rebuild the node
  graph, swap the material. K (the surface count) is structural too — the
  nsign-sum is unrolled over K in JS.
- **Value** (parameter slider, zoom, opacity, material, per-surface enable,
  bisection `tolerance`): mutate a persistent uniform only. No rebuild.

## Shader-construction invariants

1. **Degree `Nᵢ` is a build-time constant, per surface.** Everything that
   depends on `Nᵢ` (node sampling, `Bᵢ`-matrix multiply, Bernstein sign count)
   is **unrolled in JavaScript** into straight-line TSL. There are exactly two
   runtime `Loop`s over TSL `Var`s: the DFS interval search
   (`intersect/traverse.ts`) and the bisection refinement
   (`intersect/refine.ts` — an unbounded `Loop` with an early `Break()` when
   the bracket is tighter than `tolerance`). When editing the algorithm, keep
   this split — do not introduce runtime loops bounded by `Nᵢ`.
2. **No dynamic array indexing in the shader.** Coefficients live in unrolled
   JS arrays of nodes, not GPU-indexed arrays. This is deliberate (portability
   across WGSL/GLSL). The same applies to the K surfaces: the nsign-sum, the
   contributor dispatch, and the per-surface shade dispatch are all unrolled
   over K in JS, never indexed buffers. Do not "simplify" into indexed
   buffers or a dynamic dispatch.
3. **Control flow only runs inside the `Fn` body.** `If`, `Loop`, `.toVar()`,
   `.assign()` require an active builder stack. They execute when the material
   compiles, i.e. inside `Fn(() => { ... })` in
   `implicit-surface-node-material.ts` (the ray tracer parts are built inline
   there). Never call them at module top level.
4. **Premultiplied vs straight alpha.** Layer compositing inside the DFS is
   premultiplied and **front-to-back** (`Compositor.composite` in
   `src/rt/shade.ts`): each hit contributes `α·(1−A_acc)` against the
   accumulated alpha _before_ the hit's own update. `composite` returns the
   traversal stop flag — true once `A_acc ≥ 1−ε` (saturated), so opaque
   materials end the search at the first root and translucent ones early-out
   mid-DFS. The final node converts to straight alpha (`rgb / max(a, ε_float)`)
   because the material uses normal transparent blending. Preserve this at the
   boundary.
5. **Normal ignores the `1/zoom` chain-rule factor** — it is a uniform scale that
   cancels under normalization. `evalGrad` samples the derivative AST at
   `point/zoom` without rescaling. Fine; do not "fix" it.

## Lighting: injected shading backend, real WGSL function per hit

Lighting is delegated to an injected **`ShadingBackend`** (`src/rt/shading/`).
The ray-tracer core (`src/rt/shade.ts`) is compositing only — it must not import
a lighting model, a material family, or a stock `PropertyNode`. The backend
owns the model/material specifics: `prepare(builder, lightsNode)` builds the
per-fragment-scope lighting, and `select(front, back, isFront)` returns the
per-hit channel values.

`BaseShadingBackend` (`src/rt/shading/base.ts`) owns the shared scaffold and
derives a model's per-hit channels from its material property class
(`deriveChannels`): one channel per property, named after it and driving the
stock material's `<name>Node` input (a `Color` uniform becomes a `vec3` read via
`.rgb`). So a material property must be named exactly like its stock `*Node`
input minus the `Node` suffix (`color` → `colorNode`, `metalness` →
`metalnessNode`, …) — `color`/`opacity` need no special case (the stock material
widens a vec3 `colorNode` with `1.0` itself). A subclass supplies only
`makeStockMaterial()` and `makeMaterialProps()`; Physical gates optional
channels via `channelEnabled`.

`shadeCore(inputs, values)` is the per-hit read. The backend must evaluate it
inside a **real WGSL function**: `Fn(jsFunc, layout)` (with a layout) makes
Three emit `fn …` instead of inlining, so every node var inside — including the
lighting accumulators — is function-local. That is what makes the per-hit
lighting re-entrant and safe to call inside a per-surface dispatch branch.
Without a layout the body is inlined and its vars become module-scope
`var<private>`; a branch-scoped read then leaves later branches stale.

`StandardBackend` (`src/rt/shading/standard.ts`) drives a stock
`MeshStandardNodeMaterial`:

- Its `setupDiffuseColor`/`setupVariants`/`setupLighting` are called inside the
  shade Fn; the material is driven by the Fn's arguments
  (color/metalness/roughness/opacity) and the lighting context is read once per
  call.
- The model's geometry globals are replaced with per-hit slots via
  `overrideNodes` wrapped around the function **call**, not the body — the body
  is built in a nested flow where an inside-the-body override no longer
  applies. The slots are module-scope vars the body assigns before reading
  lighting.
- Override `normalView`, **`normalViewGeometry`**, `positionViewDirection`,
  `positionView`. `normalViewGeometry` is read directly by the stock
  `getRoughness`/`getGeometryRoughness` specular-AA term; missing it makes the
  model build the real normal accessor and break the vertex-varying plumbing.
- Geometry globals and property nodes come from the `TSL` namespace on
  `three/webgpu` (the canonical instances bundled with the stock model), not
  `three/tsl` or the source modules — otherwise the override silently misses.
- The material drives its output through `fragmentNode`, not
  `colorNode`/`opacityNode`: the latter run `setupDiffuseColor`, which assigns
  the shared `DiffuseColor` global at fragment top level — no declaration
  exists once it is function-local.

`lightsNode` is the renderer-managed per-scene `LightsNode`, read from
`this.lightsNode` (selective lighting) or `builder.lightsNode` in
`ImplicitSurfaceNodeMaterial.setup` and passed to `prepare` — the same node
stock lit materials consume, so the surface follows the scene's lights with no
explicit light list. The material-level pass stays off (`lights = false`), else
a second lighting context is built over the shared `LightsNode` (ambient
counted twice; a stateful model's `.toConst` state is out of scope in the
fragment stage). Do NOT build a second lights node (`lights()` carries
renderer-global state; a second build aliases the first). The proxy box geometry
has **no `normal` attribute** (`renderer.ts`): a real `normal` attribute makes
stock materials add the screen-space `getGeometryRoughness` term, whose
`dFdx`/`dFdy` are undefined inside the non-uniform DFS loop.

The stock model runs in **view space**: `positionView` matters for the point and
rect-area lights, whose nodes derive the light vector
(`AnalyticLightNode.getLightVector`) and the LTC shading point (`directRectArea`'s
`P`) from it, so it must be the **hit** in view space, not the box-face
fragment. Directional lights ignore it; the override is harmless for them.
Ambient comes from the scene `AmbientLight` via the indirect term.

**The contributor dispatch runs each surface's shade Fn and composites inside
the branch.** The traversal (`src/rt/intersect/traverse.ts`) is root-finding
only: the refine dispatch does ONLY the refinement (the refiners are TSL Fns —
function-local state, structurally branch-safe), then reports `(t, contributor)`
— the contributing surface's index as a `uint` — to the caller. The caller
`buildSurfaceColorNode` (`implicit-surface-node-material.ts`) owns the
contributor dispatch: its `onRoot(t, contributor, multiplicity)` builds an
unrolled `If(contributor == i)/ElseIf` chain; each branch computes the hit
gradient,
selects the front/back channels, calls the backend's shade Fn (a real WGSL
function — function-local state, branch-safe) and composites via
`compositor.composite`. The stop flag is a common-ancestor `bool` var assigned
inside the branch and returned after the chain. Do NOT use TSL `Switch`/`Case`
for this: verified on GPU that its Case bodies do not apply their side-effecting
assignments here — `If`/`ElseIf` is the proven primitive. Do NOT call inline
`compileProgram` inside a branch and assign the result to an outer var: the TSL
builder's var stack is not branch-scoped, so the defs `.toVar()`s the
expression reads either leak (initialized on the path where the branch took) or
misorder against the branch's control flow. `Fn`-wrapped evaluators and the
backend's layout shade Fn are safe (function-local state). And do NOT build a
second lights node (`lights()` carries renderer-global state; a second build
aliases the first).

**Every node shared across the per-surface shade dispatch boundary must be
materialized as a var at the common ancestor.** TSL emits a node's `.toVar()`
at whichever use builds first. The shade Fns are built/called inside their own
`If/ElseIf` branches, so a shared expression referenced both inside those
branches and outside them gets its var assignment emitted inside one branch;
every other branch then reads that var uninitialized. The failure is K-dependent
(whichever branch builds first wins), so it shows up on a different surface
index as K changes — easy to mistake for a material problem. The two shared
inputs are the hit point and the box-local view direction:
`buildSurfaceColorNode`'s `onRoot` does `const point = cRay.at(t).toVar()` (the
recentered ray) and
the surrounding `Fn` body does `const viewDir = nViewDir.toVar()`, both at the
common ancestor _before_ the dispatch, and passes those vars into the shade Fns
and `compositor.composite`. Symptom when missed: the affected surface's normal
collapses (`sign(dot(∇, 0)) = 0`) and it renders ambient-only. Hoist any new
shared per-fragment quantity the same way.

**Physical features are a build-time config, not value-gated.** `PhysicalBackend`
(`src/rt/shading/physical.ts`) takes a `PhysicalFeatures` record. The stock
`MeshPhysicalNodeMaterial` chooses each optional feature with a `use*` getter
(`clearcoat > 0 || clearcoatNode !== null`, …), and since our per-hit values are
always nodes the getter must be driven by setting that feature's `*Node` input
(null when off) — so **enabling a feature is structural** (it changes the
compiled WGSL) while its **values stay value-level** uniforms. The shade `Fn`'s
layout inputs and call-site arguments are built in JS per feature set, so a
disabled feature adds no parameters and no code. `clearcoatNormalView` is added
to `overrideHitGeometry` (mapped to the same per-hit view normal; harmless when
clearcoat is off) — clearcoat's extra normal supply. Implemented and verified:
clearcoat, sheen, iridescence, retroreflection. Deliberately **not** faked:
**anisotropy** (the stock derives its frame from `TBNViewMatrix`; the ray-traced
surface has no UV/tangent and the proxy box has no `tangent` attribute) and
**transmission/dispersion** (`PhysicalLightingModel.start` samples the
framebuffer via `context.backdrop` at a refracted screen position — impossible
when shading many hits per fragment in one forward pass). The app's Material
panel exposes the four implemented features as checkboxes (`#physical-features`,
only for the Physical model); a toggle is structural (rebuilds the backend +
shader and re-gates each row's feature fields without rebuilding the row DOM, so
link state survives). `?features=` seeds the set at load and stays in sync;
`parsePhysicalFeatures` warns and ignores the infeasible names. `ior`,
`specularColor` and `specularIntensity` are per-surface value uniforms on
`SurfacePhysicalMaterialProperties` (defaults 1.5 / white / 1), not
feature-gated — they replace the previously hardcoded literals.

**Front/back materials.** A surface's `material` is an inline pair of
`SurfaceStandardMaterialProperties` sets — `front` and `back` — each with its
own `color/metalness/roughness/opacity`. (The class is named after Three's
`MeshStandardMaterial` and holds only uniform properties, no shading
internals; other material families would be sibling classes.) Sides are
gradient-oriented:
front = the side whose outward normal is ∇F; the per-surface `shade(point)`
values test `gradient · viewDir` on the PRE-flip box-local gradient
(`faceForwardNormal` still orients the lighting normal; only the material
pick uses the sign) and the backend's `select(front, back, isFront)` picks the
corresponding channel set — one PBR evaluation per hit, not two contexts. The
hit's alpha is `select`ed the same
way and feeds the premultiplied compositing weight (`w = α_hit · (1−A_acc)`),
so front and back hits blend with their own opacity. The UI's per-property
"link" toggles (and the "link all" checkbox) implement the old "same
material on back side" use case value-level: they keep the back uniforms
equal to the front values (backup of the pre-link back value restored on
unlink; link state is session-only, not persisted).
Do NOT reintroduce a shader-side collapse flag — the per-hit `select` must
stay a pure gradient-sign test. All uniforms are value-level. The
reference sphere (`renderer.ts`) reads the FRONT set only — back-side params
have no mesh counterpart. Its stock material family matches the selected
lighting model (`MeshBasic/Lambert/Phong/Toon/Standard/PhysicalNodeMaterial`,
Physical with features off), so the side-by-side comparison stays valid.

Two shading-contract invariants (verified pixel-for-pixel against a
matching stock-material reference sphere):

- **The lights node must include the scene `AmbientLight`.** The renderer's
  per-scene `LightsNode` does; else the indirect diffuse term is zero and the
  surface renders darker than a mesh under the same scene.
- **The surface material must set `lights = false`** (done in the
  `ImplicitSurfaceNodeMaterial` constructor). The default `true` runs a second
  material-level lighting pass whose AmbientLightNode re-adds irradiance into
  the shared WGSL global — ambient counted twice.

The reference sphere lives behind the "show reference sphere" checkbox (the
active surface's `material.front` uniforms, same rig; box shifts to
x=−1.4 while shown). At
`zoom = 1` the ray-traced sphere coincides with it (scale 0.97 to avoid
z-fighting with the identical clip sphere) for overlay diffs.

**The override keys must be the SAME node instances the model reads.**
`overrideNodes` matches by node identity (`Node.getShared` →
`builder.context.overrideNodes.get(this)`). Importing a target from its source
module (`three/src/nodes/core/PropertyNode.js`, `three/src/nodes/accessors/*.js`)
yields a _different_ instance than the one bundled into `three/webgpu`'s stock
material (vite pre-bundle chunk split), so the override silently misses and the
global stays zero-initialized (black surface) or the real accessor builds and
breaks the vertex-varying plumbing. Import them from the `TSL` namespace on
`three/webgpu` (the canonical instance, absent from `@types/three` → `as`
cast). And wrap the override around the shade Fn **call**, not its body — the
layout function body is built in a nested flow where an inside-the-body
override no longer applies.

Lights are **real scene lights** owned by `renderer.ts` (`screen.lights`), one
per `DEFAULT_LIGHTS` entry and of that entry's `kind`: a `RectAreaLight` key, a
`PointLight` fill, and a `DirectionalLight` rim. Directional/rect-area lights
aim at the origin (`target` for directional, `lookAt(0,0,0)` for rect-area);
point lights are omnidirectional. An `AmbientLight` provides the fill.
`RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init())` must run before any
rect-area light is built (`renderer.ts` module scope) — the node path, unlike
`WebGLRenderer`, does not register the LTC tables itself. They are ordinary
scene lights: the ray-traced material reads them through the renderer's
per-scene `LightsNode` (`builder.lightsNode`), so adding/removing a light (or
changing a light's kind) is structural (shader rebuild) and moving/recoloring
one is value-level (no rebuild). The markers in `renderer.ts`
(`screen.lightMarkers`) share each light's position — and, for the rect-area
slab and the directional cone, its orientation (oriented handles, so the rotate
gizmo has a frame) — and double as gizmo handles: the `TransformControls` in
`main.ts` attaches to a clicked marker when "manipulate lights" is on and, on
`objectChange`, writes `marker.position` (all kinds) plus `marker.quaternion`
into the light. The rect-area light takes the quaternion directly; the
directional light cannot (three derives its direction from `position − target`,
ignoring the quaternion), so `syncLightFromMarker` rewrites `light.target`
along the marker's local -Z (the travel direction). Point markers are
directionless spheres. The gizmo must never fight `TrackballControls`:
`dragging-changed` disables the trackball only for the duration of a gizmo
drag, so outside a drag the camera can still be orbited (needed to reach
markers outside the initial frustum, e.g. the rim). A single `TransformControls` is one mode at a time, so the UI
`#light-transform-mode` toggle selects translate vs rotate (rotate uses the
marker's local frame = the light's frame).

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
  `code` from the `ErrorCode` enum plus optional `pos`/`input`/`end`. The
  message is plain; `formatParseError(err)` rebuilds the snippet with a caret
  under the offending character from `pos`/`input` for consumers that render
  it (`main.ts`'s `#error`). The UI prefixes `[code]` in `#error` — keep
  display-name mapping of codes/token kinds at the UI level, not in the
  parser.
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
  documented casts in `src/rt/shading/standard.ts`: the geometry globals
  (`normalView`, `normalViewGeometry`, `positionView`, `positionViewDirection`)
  and the material property nodes are absent from
  `@types/three`'s `three/webgpu` `TSL` namespace typing — destructured via an
  `as unknown as { … }` cast (see the Lighting section for _why_ the `TSL`
  namespace and not the source module). Also avoid
  `vec3(colorNode)` (no overload for `Node<"color">`); use the `.rgb` swizzle.
  If `@types/three` changes, re-run `npm run typecheck` — these casts may
  become unnecessary or new gaps may appear. `NodeBuilder.lightsNode` is a
  similar gap: `ImplicitSurfaceNodeMaterial.setup` reaches it through a
  `@ts-expect-error` tripwire (the directive becomes unused and the build
  fails once @types declares the property, forcing the workaround's removal).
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
  truth for the intersection algorithm: `nsign`
  (`intersect/nsign.ts`), `bisectf` (`intersect/refine.ts`), the
  `gets`/`next` heap helpers and the DFS (`intersect/traverse.ts`), composed
  by `intersect.ts` (`intersect`, unrolled TSL emission, runs inside
  the caller's `Fn` body, fragment or compute context alike). The
  unit-sphere clip (`clip.ts`) is resolved by the caller —
  `buildSurfaceColorNode` (`implicit-surface-node-material.ts`) via
  `recenterRay` / the GPU test page via `clipToUnitSphere` — which gates
  `intersect` on its `valid` flag and passes the resolved interval (see the
  robust clip / recentering note in Gotchas).
  Multi-surface
  rendering uses the nsign-SUM over the K surfaces (ADR-0001), wired as one
  `{classify, refine}` RootFinder per surface passed to
  `traverseIntervals` (concept names; the Bernstein classifier and bisection
  are the concrete implementations): each DFS
  interval computes `cnt = Σᵢ classifyᵢ(a,b).x` plus the last-positive
  contributor index, all unrolled over K inside the DFS. `cnt == 1` refines
  the contributing surface
  through an unrolled `If(contributor == i)` dispatch, then reports
  `(t, contributor, multiplicity)` (the surface index as a `uint`) to
  `buildSurfaceColorNode`'s `onRoot`, which runs the contributor's shade `Fn`
  and composites inside that branch — see the lighting invariant above.
  A sub-tolerance interval (width below the tolerance) short-circuits to
  emission only for `cnt ≥ 2`: for every surface whose sign count `cnt ≥ 2` the
  lower endpoint advanced by one ULP (`nextUp(a)`, the point just inside the
  interval) is reported once as a root of multiplicity `cnt`, highest surface
  index first (reverse surface order, matching the last-contributor-wins
  tie-break; ADR-0003). A `cnt ≤ 1` sub-tolerance interval does NOT
  short-circuit — it falls through to the terminal/refine path so an isolated
  simple root is not dropped (refinement at a sub-tolerance width returns the
  midpoint). `cnt` is only an upper bound on the real roots, so a genuine
  multiple root, a tight cluster of simple real roots and a near-axis complex
  conjugate pair are indistinguishable — all collapse to that one point with
  multiplicity `cnt`.

  **Endpoint roots (roots exactly on an interval endpoint) come from the
  classifier, not the sign count.** `makeClassifier` (`intersect/nsign.ts`)
  returns a `ClassifierResult` struct (`cnt`, `multA`, `multB`, all `uint`;
  the value-level `enabled` flag is applied per member, since a `select` over
  a struct is not portable): the interior sign count plus the leading and
  trailing runs of EXACTLY-zero Bernstein coefficients (= the endpoint
  multiplicities; the endpoint value is the sampled `b_0`/`b_N` for
  endpoints-sampling families, else `f(a)`/`f(b)`, so no epsilon is needed).
  Roots are emitted without refinement: an
  interior dyadic point once, by the first NON-descending interval on the left
  spine, as that point's lower endpoint (a descending interval re-visits the
  same lower edge, so it never emits); the global upper endpoint `u` by the
  first non-descending interval on the right spine (`id == 2*s - 1`, no float
  compare against `u`). An interval whose interior contributor has a root at
  its upper endpoint is deferred by descending — never refined across a root.
  The bisector (`intersect/refine.ts`) anchors on the upper endpoint (never
  reads `f` at the lower one) and returns early on an exact midpoint root.
  `onRoot`'s third argument is the hit's multiplicity (1 for a refined simple
  interior root, the zero-run length for an endpoint root, the sign-count
  bound for a sub-tolerance multiple/cluster root); the app currently
  composites once and ignores it. All of this is GPU-tested by the `cases.mjs`
  cases "dyadic endpoint root", "clip-boundary roots", "clip-boundary double
  root", "dyadic double root", "interior double root (off-dyadic)" and
  "interior triple root (off-dyadic)". There is no CPU
  adapter: end-to-end root-finding is
  tested on the GPU (`npm run test:gpu`,
  `test/gpu/` — vite + puppeteer headless Chrome, compute dispatch +
  buffer readback; cases live in `test/gpu/cases.mjs`, including multi-surface
  cases asserting root order and per-surface attribution). When editing the
  algorithm, extend `cases.mjs`.

  **Heap index and interval math are `uint`/integer.** `gets`/`next` are
  bit-op forms (`countLeadingZeros`/`countTrailingZeros`); `interval` keeps
  the numerator integer with one exact reciprocal. Limits: heap depth ≤ 31
  (uint), fraction exact for `s ≤ 2^24` and correctly rounded above.
  Regression-tested in isolation on the GPU (`test/gpu/traverse.html`, full
  uint range); `cases.mjs`'s "close root pair" case forces depth > 15.

- **The unit-sphere clip is robust (perpendicular-foot), and the app recenters
  the ray.** `clipToUnitSphere` uses `D = 1 − |foot|²` with
  `foot = origin − (origin·dir)·dir`, never the naive `b² − c` (both ~|origin|²
  while `D ≤ 1`, so it cancels catastrophically at far origins and collapses
  `[l,u]` to a point). `recenterRay` — what `buildSurfaceColorNode` uses (the
  GPU test page uses `clipToUnitSphere`) — reparametrizes about the chord
  midpoint (`|foot| ≤ 1`) and searches `s ∈ [-h, h]` (`h` the half-chord), so
  the DFS interval math, Bernstein sampling and bisection are O(1) regardless
  of camera distance, and the hit point reads back as `foot + s·dir`, avoiding
  the far-origin `origin + t·dir` cancellation. The box-length `tolerance` is
  scaled into s (`tolerance / h`, clamped) so the slider keeps its meaning.
  Both emit `.toVar()` — call inside a Fn. Regression-locked by the
  `cases.mjs` "far origin" case.
- `implicit-surface-node-material.ts` is orchestration only: its private
  `buildSurfaceColorNode` builds the parts inline (`buildRay` (`rt/ray.ts`),
  `makeEvaluators` (`rt/evaluator.ts`, per-surface Fᵢ/∇Fᵢ as shared TSL
  `Fn()`s), `recenterRay` (`rt/clip.ts`), the per-surface shade Fns +
  contributor dispatch with the shared `Compositor` (`rt/shade.ts`), and
  `intersect` (`rt/intersect.ts`)) and drives the pre-wired pipeline directly:
  traversal is front-to-back, the `intersect` `onRoot` runs the contributor's
  shade Fn (the injected backend: `select` + `shadeCore`, the latter a real
  WGSL function) and composites it in-branch; a hit's stop flag (true once
  opacity saturates) ends the search early.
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
