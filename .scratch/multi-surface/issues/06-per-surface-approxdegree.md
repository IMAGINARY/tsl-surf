# 06: Per-surface approxDegree + per-row degree display

**What to build:** Each surface whose expression is non-polynomial gets its own `approxDegree` fallback input, shown only for that row (mirroring the current `approxNote` behavior but per-row). Each row displays its computed degree as `N` (polynomial) or `∞ (Nᵢ)` (general, using that surface's fallback). Changing a surface's `approxDegree` is a structural rebuild (it changes that surface's Nᵢ). Two non-polynomial surfaces can render at different interpolant degrees simultaneously — the nsign-sum then adds sign counts computed at different degrees, which is well-defined because each `nsignᵢ` is unrolled independently per surface.

**Blocked by:** 03 — Surface-list UI

**Status:** ready-for-agent

- [ ] Each non-polynomial row shows its own approxDegree input (hidden for polynomial rows)
- [ ] Per-row degree display shows `N` or `∞ (Nᵢ)`
- [ ] Two non-poly surfaces with different fallback degrees render at their own interpolant degrees (mixed-degree nsign-sum works)
- [ ] Changing a row's approxDegree triggers a structural rebuild of that surface
- [ ] Polynomial rows never show the approxDegree input
