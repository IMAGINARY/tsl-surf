# Shading backends

Each lighting model is a `ShadingBackend<P>` (`types.ts`): `prepare` builds a
stock `Mesh*NodeMaterial` inside one layout-`Fn` (a real WGSL function, so the
lighting accumulators are function-local and safe to call inside the
per-surface dispatch branch), and `select` maps a surface's front/back material
properties to the channel values the per-hit `shadeCore` reads.

The ray-tracer core (`../shade.ts`) is compositing only and imports no lighting
model. The backend owns all model/material specifics. See AGENTS.md
("Lighting: injected shading backend, real WGSL function per hit") for the
non-obvious invariants (override keys must be the `TSL` namespace instances;
override wraps the function _call_; `lights = false` on the surface material).

All backends derive from `BaseShadingBackend<P>` (`base.ts`), which owns the
shared scaffold: the per-hit geometry slots and the `overrideNodes` wrapper, the
one layout-`Fn` shade function, the view-space prologue, and the
`setupDiffuseColor` → `setupVariants` → `setupLighting` sequence. A subclass
supplies only `makeStockMaterial()` and `makeMaterialProps()`;
`deriveChannels` turns the material property class into the channel list — one
`ShadingChannel` per property, named after it and driving the stock material's
`<name>Node` input (a `Color` uniform becomes a `vec3` read via `.rgb`). The
base derives the layout, the per-hit arguments, the front/back `select`, and the
node-input assignment from that list, so `color`/`opacity` need no special case
(the stock material widens a vec3 `colorNode` with `1.0` itself). Enabling a
Physical feature is just enabling more channels (`channelEnabled`), so a disabled
feature adds no layout input and no code.

## Per-model channel mapping

`select(front, back, isFront)` maps every channel as
`select(isFront, front.<field>, back.<field>)`, so a hit blends with the
front/back property set chosen by the gradient sign.

| Model    | Stock material                                                        | `select` channels                                                    | Stock node inputs                                                                                                                                                                                                                                                                                                                    | Geometry overrides                                                                                 |
| -------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Basic    | `MeshBasicNodeMaterial`                                               | `color` (vec3), `opacity` (float)                                      | `colorNode = vec4(color, 1)`, `opacityNode = opacity`                                                                                                                                                                                                                                                                                  | none (unlit; harmless if present)                                                                  |
| Lambert  | `MeshLambertNodeMaterial`                                             | `color`, `opacity`                                                     | `colorNode`, `opacityNode`                                                                                                                                                                                                                                                                                                           | `normalView`, `positionViewDirection`                                                              |
| Phong    | `MeshPhongNodeMaterial`                                               | `color`, `specular` (vec3), `shininess` (float), `opacity`             | `colorNode`, `shininessNode`, `specularNode`, `opacityNode`                                                                                                                                                                                                                                                                          | `normalView`, `positionViewDirection`                                                              |
| Toon     | `MeshToonNodeMaterial`                                                | `color`, `opacity`                                                     | `colorNode`, `opacityNode`                                                                                                                                                                                                                                                                                                           | `normalView`                                                                                       |
| Standard | `MeshStandardNodeMaterial`                                            | `color`, `metalness` (float), `roughness` (float), `opacity`           | `colorNode = vec4(color, 1)`, `metalnessNode`, `roughnessNode`, `opacityNode`                                                                                                                                                                                                                                                        | `normalView`, `normalViewGeometry`, `positionViewDirection`, `positionView`                        |
| Physical | `MeshPhysicalNodeMaterial` (optional features per `PhysicalFeatures`) | `color`, `metalness`, `roughness`, `opacity`, `ior` (float), `specularColor` (vec3), `specularIntensity` (float) + one per enabled feature | `colorNode`, `metalnessNode`, `roughnessNode`, `iorNode`, `specularColorNode`, `specularIntensityNode`, `opacityNode`; enabled features add `clearcoatNode`/`clearcoatRoughnessNode`, `sheenNode`/`sheenRoughnessNode`, `iridescenceNode`/`iridescenceIORNode`/`iridescenceThicknessNode`, `retroreflectivityNode` | `normalView`, `normalViewGeometry`, `positionViewDirection`, `positionView`, `clearcoatNormalView` |

In this codebase the overrides are applied uniformly for all models
(`overrideHitGeometry` in `geometry.ts`): a model simply ignores globals it does
not read, so only the first column's intent is normative.

Physical with every feature off (clearcoat / sheen / iridescence / anisotropy /
transmission / dispersion / retroreflection = 0) reduces to Standard's BSDF; the
`SurfacePhysicalMaterialProperties` defaults (`ior = 1.5`,
`specularColor = white`, `specularIntensity = 1`) give the same fixed 0.04
dielectric F0 that Standard's `setupSpecular` uses.

### Physical optional features

`PhysicalBackend` is constructed with a `PhysicalFeatures` record (all off by
default). A feature is enabled **structurally** by setting its stock `*Node`
input at build time (the stock `use*` getter is `feature > 0 || featureNode !==
null`, and our per-hit values are always nodes); the shade `Fn`'s layout and call
args are built in JS per feature set, so disabled features add no code. Feature
values are value-level uniforms on `SurfacePhysicalMaterialProperties`.

Implemented: **clearcoat** (with `clearcoatNormalView` supplied through
`overrideHitGeometry`), **sheen**, **iridescence**, **retroreflection**.
Infeasible (not faked): **anisotropy** (needs a UV/tangent frame; the proxy box
has no `tangent` attribute) and **transmission**/**dispersion** (sample the
framebuffer via `context.backdrop` at a refracted screen position — impossible
per-hit in a single forward pass). The app's Material panel exposes the four
implemented features as checkboxes (`#physical-features`, shown only for the
Physical model); a toggle is structural and rebuilds the backend. `?features=`
seeds the set at load and stays in sync; `parsePhysicalFeatures` warns and
ignores the infeasible names.

## Material property classes

`../material.ts` mirrors Three's material hierarchy:

- `SurfaceMaterialProperties` (base): `color`, `opacity`.
- `SurfaceBasicMaterialProperties`, `SurfaceLambertMaterialProperties`,
  `SurfaceToonMaterialProperties`: base only.
- `SurfacePhongMaterialProperties`: base + `specular`, `shininess`.
- `SurfaceStandardMaterialProperties`: base + `metalness`, `roughness` (+ derived
  `diffuseColor` / `f0`).
- `SurfacePhysicalMaterialProperties extends SurfaceStandardMaterialProperties`:
  adds the Physical value uniforms (`ior`, `specularColor` vec3,
  `specularIntensity`) and the optional-feature uniforms
  (`clearcoat`/`clearcoatRoughness`, `sheen` vec3/`sheenRoughness`,
  `iridescence`/`iridescenceIOR`/`iridescenceThickness`, `retroreflectivity`).
  The feature uniforms exist regardless of which features are compiled in; the
  backend reads only the enabled ones. All are value-level and per-surface.

## Selection is structural

`model.ts` is the registry: `SurfaceModelKind`, `createShadingBackend`, and
`createMaterialPair`. The model fixes the backend, the material class, and the
shader, so switching it is a structural rebuild. Material value edits
(`setColor`, `setOpacity`, …) mutate persistent uniforms and never rebuild.
