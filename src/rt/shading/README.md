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

## Per-model channel mapping

`select(front, back, isFront)` maps every channel as
`select(isFront, front.<field>, back.<field>)`, so a hit blends with the
front/back property set chosen by the gradient sign.

| Model    | Stock material                                         | `select` channels                                          | Stock node inputs                                                                                                                       | Geometry overrides                                                          |
| -------- | ------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Basic    | `MeshBasicNodeMaterial`                                | `color` (vec3), `alpha` (float)                            | `colorNode = vec4(color, 1)`, `opacityNode = alpha`                                                                                     | none (unlit; harmless if present)                                           |
| Lambert  | `MeshLambertNodeMaterial`                              | `color`, `alpha`                                           | `colorNode`, `opacityNode`                                                                                                              | `normalView`, `positionViewDirection`                                       |
| Phong    | `MeshPhongNodeMaterial`                                | `color`, `specular` (vec3), `shininess` (float), `alpha`   | `colorNode`, `shininessNode`, `specularNode`, `opacityNode`                                                                             | `normalView`, `positionViewDirection`                                       |
| Toon     | `MeshToonNodeMaterial`                                 | `color`, `alpha`                                           | `colorNode`, `opacityNode`                                                                                                              | `normalView`                                                                |
| Standard | `MeshStandardNodeMaterial`                             | `color`, `metalness` (float), `roughness` (float), `alpha` | `colorNode = vec4(color, 1)`, `metalnessNode`, `roughnessNode`, `opacityNode`                                                           | `normalView`, `normalViewGeometry`, `positionViewDirection`, `positionView` |
| Physical | `MeshPhysicalNodeMaterial` (all optional features off) | `color`, `metalness`, `roughness`, `alpha`                 | `colorNode`, `metalnessNode`, `roughnessNode`, `iorNode = 1.5`, `specularColorNode = white`, `specularIntensityNode = 1`, `opacityNode` | `normalView`, `normalViewGeometry`, `positionViewDirection`, `positionView` |

In this codebase the overrides are applied uniformly for all models
(`overrideHitGeometry` in `geometry.ts`): a model simply ignores globals it does
not read, so only the first column's intent is normative.

Physical with every feature off (clearcoat / sheen / iridescence / anisotropy /
transmission / dispersion / retroreflection = 0) reduces to Standard's BSDF;
supplying `ior = 1.5`, `specularColor = white`, `specularIntensity = 1` gives the
same fixed 0.04 dielectric F0 that Standard's `setupSpecular` uses.

## Material property classes

`../material.ts` mirrors Three's material hierarchy:

- `SurfaceMaterialProperties` (base): `baseColor`, `alpha`.
- `SurfaceBasicMaterialProperties`, `SurfaceLambertMaterialProperties`,
  `SurfaceToonMaterialProperties`: base only.
- `SurfacePhongMaterialProperties`: base + `specularColor`, `shininess`.
- `SurfaceStandardMaterialProperties`: base + `metalness`, `roughness` (+ derived
  `diffuseColor` / `f0`).
- `SurfacePhysicalMaterialProperties extends SurfaceStandardMaterialProperties`
  (no extra fields while features are off).

## Selection is structural

`model.ts` is the registry: `SurfaceModelKind`, `createShadingBackend`, and
`createMaterialPair`. The model fixes the backend, the material class, and the
shader, so switching it is a structural rebuild. Material value edits
(`setBaseColor`, `setAlpha`, …) mutate persistent uniforms and never rebuild.
