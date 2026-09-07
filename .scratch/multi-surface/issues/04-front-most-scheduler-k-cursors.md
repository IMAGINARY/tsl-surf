# 04: Front-most scheduler + K cursors (multi-surface render, hardcoded list)

**What to build:** The union actually renders. A front-most scheduler drives K cursors (one per surface), each a two-phase cursor from ticket 02, statically bound at build time to its own `evalFᵢ` / `evalGradᵢ` / `MaterialParamsᵢ` (no runtime surface-index select in the shader). The scheduler descends the smallest-left-edge unresolved interval across all surfaces so hits emit in global front-to-back order structurally; `onHit` fires when a bracket is narrower than `tolerance`; on sub-tolerance width with several surfaces still participating (tangency/crossing) it emits all of them in surface order (ADR-0001, Q12a). Driven by a hardcoded in-code list of 2–3 surfaces — no UI yet.

**Blocked by:** 02 — Two-phase cursor engine; 03 — Per-degree evaluator factory

**Status:** ready-for-agent

- [ ] Two overlapping surfaces (e.g. two offset balls) render unioned in the same proxy geometry
- [ ] Hits composite in correct global front-to-back order, each with its own surface's material
- [ ] Per-surface root budget prunes empty regions (a surface whose count reads 0 is not re-searched in that subtree)
- [ ] Sub-tolerance multi-surface overlap emits all participants in surface order
- [ ] `test/gpu/cases.mjs` gains a 2-surface case; `npm run test:gpu` green
- [ ] Per-surface materials selectable via the hardcoded list (front/back per surface)
