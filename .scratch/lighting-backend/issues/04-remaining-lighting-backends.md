# 04: Remaining lighting backends + material property classes

**What to build:** Basic, Lambert, Phong, Toon, and Physical (features off) are selectable and render correctly, each with its own user-facing material property class (Physical extends Standard). Model and feature selection is structural; material values are value-level.

**Blocked by:** 03

**Status:** ready-for-agent

- [x] Each of the five models renders correctly against its matching stock node material reference.
- [x] Each model has a material property class exposing the fields it needs; Standard and Physical share a base.
- [x] Selecting a model or feature set triggers a structural rebuild; material value edits do not.
- [x] The per-model channel mapping (material properties to backend channels) is documented.

## Comments

**2026-09-22 — done (commits `9fbb6b9`, `249a6d3`).** Added the
`basic`/`lambert`/`phong`/`toon`/`physical` backends (layout-`Fn` +
`overrideHitGeometry`, same recipe as Standard), the per-model material classes
(`SurfaceMaterialProperties` base; Standard/Physical share it), and the
`SurfaceModelKind` registry. `?model=<kind>` selects the model (structural
rebuild); value edits stay value-level. Channel mapping in
`src/rt/shading/README.md`. Verified: `npm run typecheck`, `npm test`,
`npm run build`, `npm run test:gpu` green; all six models render via headless
Chrome (`data-status=rendered`, no error/warn console), screenshots eyeballed.
