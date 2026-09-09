# 02: Multi-surface finder core (nsign-sum)

**What to build:** The union renders, via the nsign-sum scheme from ADR-0001. `finder.find` takes K surface evaluators (each `evalFᵢ` with its own degree Nᵢ / nodes / B matrix, Nᵢ possibly differing per surface) and K hit shaders. Inside the DFS, each interval computes `cnt = Σᵢ nsignᵢ(a,b)` plus `lastIdx` = the last surface index whose `nsignᵢ > 0` — all unrolled in JS over K (no dynamic indexing, invariant 2). Three-way branch: `cnt == 0` → next heap node; `cnt == 1` → bisect the contributing surface via an unrolled `If(lastIdx.equal(i))` dispatch over K bisectors, then `onHit` into that surface's `HitShader` (own `MaterialParamsᵢ`); `cnt > 1` → descend. `traverse.ts` stays byte-identical — the sum, contributor var, and dispatch live in closures built inside `finder.find`. Driven by a hardcoded in-code list of 2–3 surfaces in `main.ts` — no UI yet.

**Blocked by:** 01 — Prefactor: per-surface config container

**Status:** done (see revision note below)

**Revision (shading dispatch):** the ticket's "K hit shaders, `onHit` into
that surface's `HitShader`" was NOT implementable as written. The stock
lighting context cannot be evaluated twice per fragment (verified in
generated WGSL: the second read's `outgoingLight` sums post-reset
accumulators → black surface), and reading `shade` inside the
`If(contributor == i)` dispatch scopes its first emission inside branch 0.
Instead the finder's `onHit` receives the contributor as a **runtime TSL
value** and runs once, outside the dispatch; `makeCompositeHitShader` folds
the per-surface gradients/materials into one input set via
`select(contributor == i, …)` before a single shared lighting evaluation.
Recorded in AGENTS.md ("One lighting evaluation per fragment"). All other
acceptance criteria hold as written (GPU tests assert root order +
attribution, including the last-contributor-wins overlap case).

- [ ] Two overlapping surfaces (e.g. two offset balls) render unioned in the same proxy geometry
- [ ] Roots emit front-to-back (DFS order), each shaded with its own surface's front/back material
- [ ] `cnt == 1` bisects only the contributing polynomial (contributor index dispatch)
- [ ] A surface with `nsignᵢ == 0` on an interval is not re-searched in that subtree (the sum carries it)
- [ ] Overlapping/tangent surfaces at sub-tolerance width resolve in reverse surface order (last contributor wins — accepted v1 limitation, documented in ADR-0001)
- [ ] `traverse.ts` unchanged; all multi-surface logic lives in `finder.ts` closures
- [ ] `test/gpu/cases.mjs` gains a 2-surface case asserting root order AND per-surface attribution; `npm run test:gpu` green
- [ ] Per-surface materials selectable via the hardcoded list (front/back per surface)
- [ ] Degree work remains unrolled in JS per surface (AGENTS.md invariant 1 preserved)
