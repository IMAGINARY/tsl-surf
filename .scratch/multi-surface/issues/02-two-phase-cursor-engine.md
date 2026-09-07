# 02: Two-phase cursor engine (single surface, unified subdivision)

**What to build:** Replace the isolate→separate-bisection split with the unified subdivision process from ADR-0001, still at K=1 (one cursor, no scheduler yet). Per cursor: isolate phase (descend by Bernstein sign count while count > 1, prune on 0) → flip to refine phase the instant the count reads exactly 1, freezing the reference sign at the flip → classical bisection (one midpoint sample per level) → `onHit` when the bracket is narrower than `tolerance`. The two runtime loops (DFS + separate bisection) collapse into one; `maxIterations` folds into the subdivision depth.

**Blocked by:** 01 — Prefactor: per-surface config container

**Status:** ready-for-agent

- [ ] Single-surface rendering runs on the unified subdivision engine (no separate bisection runtime loop)
- [ ] Refine phase freezes the reference sign at the nsign==1 flip and bisects by midpoint sign thereafter
- [ ] Existing `npm run test:gpu` root-finding cases pass unchanged on the new engine
- [ ] Single-surface rendered output is visually unchanged
- [ ] `maxIterations` no longer a separate bound (subdivision depth / step cap is the single loop bound)
