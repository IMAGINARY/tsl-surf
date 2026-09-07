# 03: Per-degree evaluator factory

**What to build:** Introduce a per-degree cache `N → (Fray) → nsign` so the Bernstein sign-count subgraph (nodes `li`, matrix `B`, the unrolled sampling + B-multiply) is built once per distinct degree and shared across surfaces of the same degree. K is still 1 (factory holds a single entry), so no behavior change yet — this sets up degree sharing for the multi-surface ticket.

**Blocked by:** 01 — Prefactor: per-surface config container

**Status:** ready-for-agent

- [ ] A factory maps degree N to a reusable sign-counter builder
- [ ] Requesting the same N twice reuses the built subgraph (no duplicate unrolled code)
- [ ] Single-surface render is behaviorally identical (visual + `npm run test:gpu` green)
- [ ] Degree-dependent work remains unrolled in JS (AGENTS.md invariant 1 preserved)
