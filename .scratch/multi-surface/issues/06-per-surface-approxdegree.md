# 06: Per-surface approxDegree + per-row degree display

**What to build:** Each surface whose expression is non-polynomial gets its own `approxDegree` fallback input, shown only for that row (mirroring the current `approxNote` behavior but per-row). Each row displays its computed degree as `N` (polynomial) or `∞ (Nᵢ)` (general, using that surface's fallback). Changing a surface's `approxDegree` is a structural rebuild (it changes that surface's Nᵢ). Two non-polynomial surfaces can render at different interpolant degrees simultaneously — the nsign-sum then adds sign counts computed at different degrees, which is well-defined because each `nsignᵢ` is unrolled independently per surface.

**Blocked by:** 03 — Surface-list UI

**Status:** done

As specified: the global approx-degree slider is gone; each row owns a
`surf-approx` range input (2–16), shown only while the row's expression is
general (hidden for polynomial rows), wired structural (changes that
surface's Nᵢ). Per-row degree display shows `N` or `∞ (Nᵢ)`; the global
approx-note is removed (the hint lives inside the per-row approx block).
Verified: a degree-2 ball and a degree-12 interpolant of
`sin(3x)+sin(3y)+sin(3z)` render simultaneously (mixed-degree nsign-sum),
and the per-row slider updates that row's display `∞ (8) → ∞ (12)`.

- [ ] Each non-polynomial row shows its own approxDegree input (hidden for polynomial rows)
- [ ] Per-row degree display shows `N` or `∞ (Nᵢ)`
- [ ] Two non-poly surfaces with different fallback degrees render at their own interpolant degrees (mixed-degree nsign-sum works)
- [ ] Changing a row's approxDegree triggers a structural rebuild of that surface
- [ ] Polynomial rows never show the approxDegree input
