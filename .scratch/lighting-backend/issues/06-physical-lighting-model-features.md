# 06: All PhysicalLightingModel features

**What to build:** The physical backend supports every optional feature of the physical lighting model — clearcoat, sheen, iridescence, anisotropy, transmission, dispersion, retroreflection. Enabling a feature is structural and composes the property and geometry supplies that feature needs.

**Blocked by:** 04

**Status:** done

- [x] Each feature can be enabled and renders correctly against the stock physical material reference, or is explicitly documented as infeasible with rationale.
- [x] Clearcoat includes its extra normal supply; features needing geometry (anisotropy tangents, transmission world position and backdrop) receive it.
- [x] Enabling or disabling a feature triggers a structural rebuild; feature values are value-level.
- [x] Feasibility limits documented (for example, transmission and dispersion sample the framebuffer; anisotropy needs tangents).

## Comments

**2026-09-22 — done (commit `02452b0`).** `PhysicalBackend` now takes a
build-time `PhysicalFeatures` record. The stock `MeshPhysicalNodeMaterial`
decides each feature with a `use*` getter (`clearcoat > 0 || clearcoatNode !==
null`, …), and our per-hit values are always nodes, so a feature is selected by
explicitly setting (or leaving null) its `*Node` input. That bakes the feature
set into straight-line WGSL, so enabling is structural; values stay value-level
uniforms.

**Implemented + verified against the stock reference sphere:**

- **clearcoat** — `clearcoat` + `clearcoatRoughness` nodes; `clearcoatNormalView`
  is supplied through `overrideHitGeometry` (mapped to the same per-hit view
  normal; harmless when clearcoat is off).
- **sheen** — vec3 `sheen` + `sheenRoughness`.
- **iridescence** — `iridescence` + `iridescenceIOR` + `iridescenceThickness`.
- **retroreflection** — `retroreflectivity`.

The shade `Fn`'s layout inputs and call-site arguments are built in JS per
feature set (base channels plus one per enabled feature), so disabled features
add no function parameters and no code. `SurfacePhysicalMaterialProperties`
gains the feature uniforms and setters (value-level); the reference sphere binds
the same feature node inputs so the comparison stays valid. `?features=` (e.g.
`?model=physical&features=clearcoat,sheen`) selects the set — no UI needed.

**Documented infeasible (not faked):**

- **anisotropy** — `MeshPhysicalNodeMaterial.setupVariants` derives
  `alphaT`/`anisotropyT`/`anisotropyB` from `TBNViewMatrix`, i.e. a UV/tangent
  frame. The ray-traced surface has no UV or tangent frame and the proxy box
  carries no `tangent` attribute, so there is no meaningful anisotropic frame.
- **transmission** and **dispersion** — `PhysicalLightingModel.start` samples
  the framebuffer (`viewportMipTexture`/`viewportOpaqueMipTexture`) at a
  refracted screen position and stores it in `context.backdrop`. That is a
  screen-space effect fundamentally incompatible with shading many hits per
  fragment in a single forward pass: the background behind a hit does not exist
  yet when the hit is shaded. Dispersion only acts through transmission.

`parsePhysicalFeatures` recognises the infeasible names, warns, and ignores them
so the URL never crashes the app.

**Verification.** `npm run typecheck`, `npm test`, `npm run build`,
`npm run test:gpu` all green. Headless Chrome (`data-status=rendered`, no
`error`/`warn` console) with a single `x^2+y^2+z^2-0.9409` ball at `zoom=1` and
the reference sphere on: each of clearcoat/sheen/iridescence/retroreflection
enabled alone changes the surface and the reference sphere consistently
(sharper clearcoat highlight; soft gray sheen; pink-tinted iridescent
highlights; broad retroreflective lobe). WGSL for clearcoat confirmed the shade
`fn6` carries the clearcoat args with function-local
`clearcoatRadiance`/`clearcoatSpecularDirect`/`clearcoatSpecularIndirect`, while
`?model=physical` with no features emits zero clearcoat code and a clearcoat-free
layout (structural gating). `?features=anisotropy,transmission,dispersion` warns
three times and still renders.
