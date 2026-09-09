# 03: Surface-list UI (add / remove / enable / per-row material)

**What to build:** The user-facing surface list replaces the single expression input. Each row: expression input + enable checkbox + collapsible front/back material block (reusing the existing single-surface controls as a template, including per-property link toggles) + delete button. An "add surface" button appends a row (no cap). Rebuild granularity: add/remove/expression-edit are structural rebuilds; enable and all material sliders are value-level (no recompile). Preset selection writes into the active row. The reference sphere binds to the active row's front material.

**Blocked by:** 02 — Multi-surface finder core (nsign-sum)

**Status:** done

**Revision:** material block moved fully into each row (`SurfaceRow` owns the
front/back controls + link toggles per row, cloned from
`#surface-row-template`); the old global "Material" details section is gone
(link state is per-row, not yet persisted — ticket 05). The "active row"
concept (focused expression input) receives presets and drives the reference
sphere via `renderer.setReferenceMaterial`. Degree display moved per-row
(`.surf-degree`); the global approx-note shows when any row falls back. The
global approx-degree slider still writes all specs until ticket 06.

- [ ] User can build the hardcoded multi-surface scene from ticket 02 entirely through the UI
- [ ] Add/remove/expression-edit trigger a structural rebuild; enable + material tweaks do not (value-level)
- [ ] Each row carries its own front/back material with link toggles, independent of other rows
- [ ] Preset dropdown writes into the active row, not the whole list
- [ ] Reference sphere follows the active row's front material (hidden when no active surface)
- [ ] `npm run test:gpu` still green; single-surface flow unaffected
