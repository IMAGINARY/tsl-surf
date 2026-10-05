# 05: Lighting-model selector, per-model panel, model-aware reference sphere

**What to build:** UI to choose the lighting model, a material panel that shows the selected model's fields with the existing link toggles, and a reference sphere that uses the matching stock material so the side-by-side comparison stays valid. Switching models is structural.

**Blocked by:** 04

**Status:** done

- [x] The model selector switches the backend; the render updates after a structural rebuild.
- [x] The panel and link toggles bind to the selected model's properties.
- [x] The reference sphere uses the matching stock material and tracks the front property set.
- [x] Browser smoke passes (`data-status=rendered`, clean console).

## Comments

**2026-09-22 — done.** Added a `#model` selector (from `SURFACE_MODEL_KINDS`,
initialized from `?model=`, kept in sync on change) that drives the structural
rebuild: every surface's material pair is rebuilt for the new model with
overlapping values preserved (baseColor/alpha always; metalness/roughness
across Standard-family; specular/shininess across Phong), rows are recreated so
the material panel shows the selected model's fields with working per-field
link toggles, and the reference sphere swaps to the matching stock material
(`MeshBasic/Lambert/Phong/Toon/Standard/PhysicalNodeMaterial`). Material value
edits stay value-level (no rebuild). Verified: `npm run typecheck`, `npm test`,
`npm run build`, `npm run test:gpu` green; all six models via headless Chrome
(`data-status=rendered`, no error/warn console), reference sphere eyeballed per
model, active-surface front-set tracking confirmed, structural-vs-value
granularity confirmed (rows recreated only on model switch).
