# Multiplicity-aware root isolation

The nsign-sum DFS (ADR-0001) emits a root only when `cnt == 1`. A root of
multiplicity `m` — a repeated factor like `F = G²`, `G³`, … — gives `cnt == m`
on every interval holding it, so `cnt` never reaches 1 and the whole component
of multiplicity > 1 is missed. The renderer dropped doubled spheres,
`(x²+y²+z²−1)²`, `x²`, `A²·B`, and any tangential (even-multiplicity) crossing.

## Decision

Keep the single heap-index DFS and the nsign-sum, but make the interval
classification multiplicity-aware: **subdivide any `cnt > 1` to a terminal
width, then classify there.** The terminal width is the existing `tolerance`
uniform (value-level, the same one the bisector early-stops on), so no new
uniform or UI is introduced.

At a terminal interval (`width ≤ tolerance`):

- `cnt == 0` → prune (unchanged).
- `cnt == 1` → simple root; bisect and emit (unchanged).
- one contributor, **odd** count → odd-multiplicity root.
- one contributor, **even** count and `p' = ∇F·ray.dir` changes sign across the
  interval → even-multiplicity (touching) root.
- one contributor, even count, no `p'` sign change → positive dip (no root);
  prune.
- multiple contributors at sub-tolerance width → reverse-order
  last-contributor-wins (ADR-0001 v1).

A genuine multiple root (single contributor, `cnt > 1`) is emitted on the
**viewer-facing side** of the terminal interval — half a terminal step before
the near endpoint — not at the root. On a component of multiplicity `m`,
`∇F = m·G^{m-1}·∇G` vanishes on the surface, so the normal is undefined at the
root; sampling just outside the near edge keeps `G`'s pre-crossing sign and
bounds the residual away from zero, so the normal direction, the front/back
material select and the lighting stay stable instead of speckling between the
two sides. Simple roots keep the bisected `t` (their gradient is nonzero
there).

`p'` is evaluated from the **direct gradient** (`IntersectSurface.grad` plus
`NormalizedRay.dir`), not from the Bernstein coefficient differences. The
differences `bᵢ₊₁ − bᵢ` are mathematically the coefficients of `p'`, but at the
terminal width they are differences of near-equal tiny values and suffer
catastrophic cancellation; a direct `∇F·dir` evaluation is cancellation-free.

Two supporting changes:

- `countSignChanges` skips zero coefficients (the Descartes convention) so the
  parity of the count bounds the number of roots counted with multiplicity,
  which the classifier relies on. The naive adjacent-pair form
  `Σ |sign(b_k) − sign(b_{k−1})| / 2` (half credit per zero adjacency) is
  wrong: a zero run between two **same-signed** coefficients scores `1.0`
  though it is not a sign change, corrupting the parity (e.g. `[1, 0, 1]` → 1
  instead of 0). Carrying the last nonzero sign through the sequence is the
  fix.
- The DFS `Break`s at the 0 end-of-traversal sentinel, so `maxSteps` is a pure
  safety bound and may be raised to cover the extra depth
  (`~2·log₂(range/tolerance)` nodes per multiple root). The search interval is
  inset by a tiny relative pad so a root exactly on a dyadic subdivision point
  (e.g. `t = ±0.5` for a ray through the origin) is not split away as an
  endpoint non-root.

## Considered options

- **Coefficient-difference derivative test.** Rejected: cancellation at the
  terminal width yields false even-multiplicity hits on neighbouring intervals.
- **Deflation / polynomial gcd or recursive Rolle over derivative orders.**
  Robust for every multiplicity, but a large rewrite of the traversal and
  ill-conditioned in f32 for clustered roots. Deferred; the single-level
  classifier covers the practical cases.
- **Build-time square-free reduction of the expression.** Fixes the normals
  cleanly for explicit repeated factors, but is not a runtime method and misses
  expanded polynomials.

## Consequences

- Doubled, tripled, … surface components now render. The normal is the direct
  gradient sampled on the viewer-facing side of the terminal interval, where it
  is nonzero and consistently oriented (the limiting normal from the viewer's
  side) — instead of at the root, where it vanishes and its sign is noise.
- Robust for multiplicity 2 and even multiplicities. Odd multiplicities are
  handled by the parity branch; at very high multiplicity (≥ 5) the flat root's
  Bernstein coefficients fall below the f32 noise floor and adjacent terminal
  intervals can emit duplicate or spurious hits. Accepted v1 limitation.
- A multiple root that lands exactly on a subdivision point in f32 has no sign
  change at the shared endpoint and can be missed (a sparse hole); simple roots
  are immune because their interval has `cnt == 1`. Accepted v1 limitation.
- Still exactly two runtime loops (DFS + bisection); the classification adds
  branches, not loops (AGENTS invariant 1). `derivSign` is a TSL `Fn`
  (function-local, branch-safe), consulted only on terminal intervals of the
  contributor.
- `defaultMaxSteps` grows to budget the deeper traversal; the `Break` keeps the
  common path free.