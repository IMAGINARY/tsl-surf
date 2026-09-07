# 07: Versioned persistence (delete-on-mismatch with user notice)

**What to build:** All settings — the surface list (expressions, per-surface front/back materials, enable states, link states) plus zoom — persist to localStorage under a single versioned key (e.g. `tsl.surfaces`, `{ version, … }`). On load: no stored data → fresh defaults; stored data with no `version` field → delete it and show a user-facing notice that settings were reset; stored `version` ≠ current → delete + notice; match → restore. No migration of pre-version data (the legacy `tsl.material.linkState` key is left orphaned, not read). The notice is a dismissible in-app message, not `window.alert`.

**Blocked by:** 05 — Surface-list UI

**Status:** ready-for-agent

- [ ] Reload restores the full multi-surface scene (expressions, materials, enables, links, zoom)
- [ ] Stored data lacking a version is deleted with a user-facing reset notice
- [ ] Stored data with a mismatched version is deleted with a user-facing reset notice
- [ ] Matching version restores cleanly
- [ ] No attempt to migrate pre-version/legacy keys
