# 05: Versioned persistence (delete-on-mismatch with user notice)

**What to build:** All settings — the surface list (expressions, per-surface front/back materials, enable states, link states) plus zoom — persist to localStorage under a single versioned key (e.g. `tsl.surfaces`, `{ version, … }`). On load: no stored data → fresh defaults; stored data with no `version` field → delete it and show a user-facing notice that settings were reset; stored `version` ≠ current → delete + notice; match → restore. No migration of pre-version data (the legacy `tsl.material.linkState` key is left orphaned, not read). The notice is a dismissible in-app message, not `window.alert`.

**Blocked by:** 03 — Surface-list UI

**Status:** done

As specified: one key `tsl.surfaces`, `{ version: 1, sharedDefs, zoom,
surfaces: [{expression, enabled, approxDegree, material(front+back+linkState)}] }`.
Load in `src/persistence.ts` (`loadSettings`): fresh / restored / reset;
missing version, mismatched version, and corrupt JSON all delete the entry
and show a dismissible in-app notice (`#notice`). The legacy
`tsl.material.linkState` key is orphaned (never read). Saves are debounced
(250 ms) from rebuild() and value-level edits. CPU tests cover all five
paths; browser-verified: mutate → reload restores expressions/enables/zoom,
and a v999 entry shows the notice and falls back to the demo scene.

- [ ] Reload restores the full multi-surface scene (expressions, materials, enables, links, zoom)
- [ ] Stored data lacking a version is deleted with a user-facing reset notice
- [ ] Stored data with a mismatched version is deleted with a user-facing reset notice
- [ ] Matching version restores cleanly
- [ ] No attempt to migrate pre-version/legacy keys
