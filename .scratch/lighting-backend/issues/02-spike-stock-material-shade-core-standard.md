# 02: Spike — prove stock-material shadeCore on Standard

**What to build:** A spike answering whether a stock standard node material can be driven inside a self-contained shade `Fn` — function-local lighting, hit geometry passed in, material channels as arguments — rendering Standard correctly against the reference sphere. Deliverable is knowledge plus a minimal prototype, an inspected WGSL dump, and a written go/no-go with the fallback spelled out.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A shade `Fn` built from a stock standard node material renders the standard surface matching the reference sphere (overlay diff).
- [ ] Generated WGSL inspected: the lighting context and lights node build inside a nested `Fn`; geometry overrides accept `Fn` parameter nodes; property-node assignments inside the `Fn` emit valid writes; LUT reads remain valid in the loop-called `Fn`.
- [ ] Material property globals do not corrupt output alpha (fragment-node path).
- [ ] Written go/no-go. On no-go, the fallback (per-model override lists plus channel specs behind the same seam) is documented.

## Comments

**2026-09-21 — spike result: GO.**

Prototype: `StandardBackend` — a stock `MeshStandardNodeMaterial` driven inside one
self-contained `Fn` (material channels as args; hit geometry injected via
`overrideNodes`). Switched into `main.ts`; the Standard surface renders correctly
(two-sphere demo, `data-status=rendered`, clean console).

WGSL inspected (fragment shader, ~47 KB):

- The lighting accumulators (`directDiffuse`, `directSpecular`,
  `indirectDiffuse`, `indirectSpecular`, `radiance`, `irradiance`,
  `iblIrradiance`, `ambientOcclusion`, `outgoingLight`) are emitted as
  **module-scope `var<private>`**, not function-local. The `Fn` was inlined into
  `main` (single call site). Fine for the current one-read-per-hit architecture,
  but a caveat for ticket 03's in-branch composite: the accumulator resets must
  stay inside the per-hit call site.
- `normalView`, `positionView`, `positionViewDirection` do **not** appear in the
  generated WGSL — the geometry override with `Fn` parameter values fully
  replaces the vertex-pipeline globals.
- Material property writes (`DiffuseColor`, `Metalness`, `Roughness`,
  `SpecularColor`, `SpecularColorBlended`, `SpecularF90`, `DiffuseContribution`)
  are present and emitted inside the Fn body.
- LUT reads appear as `textureSample` (3×); no `textureSampleLevel`. The pipeline
  compiles and renders, so the non-uniform-control-flow concern is empirically
  OK (unchanged from the override backend).
- Output alpha path intact; opaque demo renders correctly.

No fallback needed. Ticket 03 formalizes: remove `ShadeStruct`/outside-dispatch,
composite inside the contributor branch, and decide `PhysicalOverrideBackend`'s
fate (keep as fallback or delete).

**2026-09-22 — follow-up: forcing a real WGSL function (proper scoping) works.**

`Fn(jsFunc, layout)` forces Three to emit an actual WGSL function instead of
inlining it (`ShaderNodeInternal.build` only takes the `buildFunctionNode` path
when `shaderNode.layout` is set). Verified in the generated WGSL:

- `fn fn6(point, normal, viewDir, color, metalness, roughness, alpha) -> vec4<f32>`
  is emitted; all lighting accumulators (`directDiffuse`, `DiffuseColor`,
  `outgoingLight`, …) are function-local (219 local `var`s, 0 `var<private>`).
  Top-level `var<private>` dropped 339 → 116. This makes per-hit lighting
  re-entrant and branch-safe (unblocks ticket 03's in-branch composite).
- Required fixes to make it compile with a stock material:
  1. `getRoughness` (stock `setupVariants`) reads `normalViewGeometry`
     directly, bypassing the `normalView` override → the real normal accessor
     was built and broke the vertex-varying plumbing. Add
     `normalViewGeometry` to the `overrideNodes` map.
  2. `ImplicitSurfaceNodeMaterial` must drive `fragmentNode`, not
     `colorNode`/`opacityNode`: the latter run `setupDiffuseColor`, which
     assigns the shared `DiffuseColor` global at fragment top level — no
     declaration exists once it is function-local.
- Geometry globals must come from the `TSL` namespace of `three/webgpu`
  (canonical instances for the stock model), not `three/tsl`.
- Overrides must wrap the function *call*, not the body: the body is built in a
  nested flow where an inside-the-body `overrideNodes` no longer applies.
- `PhysicalOverrideBackend` still inlines (module-scope accumulators); the stock
  backend now gets function-local scoping.

**2026-09-22 — pixel comparison vs the override backend.**

At a fixed 1200×900 window (1290×1800 PNG, UI hidden, same camera), the stock
Standard backend differs from `PhysicalOverrideBackend` only on the upper
rims / highlight edges of the two spheres:

- 6818 px (0.294%) Δ>8, mean 0.146, max 150.
- After deleting the proxy box's meaningless `normal` attribute (which made
  `getGeometryRoughness` add `dFdx/dFdy(normalViewGeometry)` — a screen-space
  derivative undefined inside the non-uniform DFS loop): 5417 px (0.233%).

The remaining difference is the stock material's Fresnel energy term: the
override backend left `specularColor`/`specularF90` at 0 (no `F_Schlick`),
while the stock path sets `specularColor = 0.04`, `specularF90 = 1` and
suppresses diffuse by `(1−F)`. That is physically correct and matches
`MeshStandardNodeMaterial`.

Decision: keep the stock-correct Fresnel behavior and the proxy-normal removal;
treat the crease darkening at the two-sphere union as geometry (a normal
discontinuity the single reference sphere does not have).
