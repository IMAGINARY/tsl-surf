# Root isolation at interval endpoints

The intersector isolates roots of `p(t) = F(ray(t))` with the Bernstein sign
count over each DFS interval, then bisects the isolated root. That count
describes the **open** interval `(a, b)`: a root exactly on a subdivision
endpoint is invisible to both adjacent children (`cnt == 0`), and the global
clip endpoints `l`/`u` are never any interval's interior at all. Result: a
simple or multiple root that lands exactly on a dyadic point (or on the clip
sphere) is silently dropped whenever the parent interval is subdivided for a
sibling root.

The classifier now also reports the endpoint multiplicities, and the traversal
owns where and how those roots are emitted.

## Decision

`makeClassifier` (`src/rt/intersect/nsign.ts`) returns a `ClassifierResult`
struct (`cnt`, `multA`, `multB`, all `uint`) from one Bernstein-coefficient
pass: `cnt` = interior sign count (unchanged); `multA`/`multB` = lengths of
the leading/trailing run of Bernstein coefficients that are EXACTLY zero, i.e.
the root multiplicities at the lower/upper endpoint. The endpoint value itself
is `b_0`/`b_N` for node families that sample the endpoints (`equidistant`,
`chebyshev-lobatto`: their `B` row 0 / row N is the unit vector, so the
coefficient equals `f(a)`/`f(b)` exactly); for `chebyshev`, whose endpoints are
not nodes, `f(a)`/`f(b)` is evaluated directly instead of using the
reconstructed coefficient. The value-level `enabled` flag is applied per
member (a `select` over a whole struct is not portable).

The DFS (`src/rt/intersect/traverse.ts`) uses **lower-endpoint attribution**:

- An interval is _terminal_ iff `cnt ≤ 1` and the interior contributor has no
  root at its upper endpoint (otherwise it descends — a bracket is never
  refined across a root).
- A terminal interval emits its **lower-endpoint** root(s) (if any) without
  refinement. A descending interval never emits, so an interior dyadic point is
  emitted exactly once, by the first terminal interval on the left spine (a
  descending interval re-visits the same lower edge). The global lower endpoint
  `l` falls out of this rule.
- The **global upper endpoint** `u` has no successor interval to own it, so the
  first terminal interval on the right spine (heap test `id == 2*s - 1`, exact,
  no float compare against `u`) emits it.
- `refine` (`src/rt/intersect/refine.ts`) anchors on the upper endpoint, which
  is guaranteed non-zero by the deferral rule; it never reads `f` at the lower
  endpoint (which may be a root) and returns immediately on an exact midpoint
  root.

`onRoot` gains a third argument, the hit multiplicity (1 for an interior root,
the zero-run length for an endpoint root); it is called once per distinct
point. The app composites once and ignores it.

## Considered Options

- **Upper-endpoint attribution.** Symmetric to the chosen rule; would make the
  global _lower_ endpoint `l` the single special case instead. Chosen against
  only to keep the existing front-to-back emit point (a lower endpoint is
  visited before the interior root of the same interval) and left the clip
  exit `u` as the special case.
- **An explicit pre-pass over `[l, u]` for both global endpoints.** Rejected:
  the traversal-only rule covers both with one special case; a pre-pass spends
  two extra classifier calls per fragment.
- **Scale-relative epsilon on the endpoint coefficient.** Rejected: because the
  coefficient is reconstructed for `chebyshev` (and through the interpolation
  matrix in general), a loose epsilon is needed — and it then treats a
  genuinely small but NONZERO endpoint value as a root: e.g. `(x^2-y^2+z^2)^2`
  near its cone apex, where `F` is tiny over a wide region but never reaches
  zero, minting phantom roots that fatten the surface into a hyperboloid. Using
  the true endpoint value (`b_0`/`b_N` when sampled, else `f(a)`/`f(b)`) permits
  an exact-zero test instead.
- **Emit an endpoint root `m` times.** Rejected: `m` is a runtime value bounded
  by `N`, so `m` emissions would need a runtime loop (AGENTS.md invariant 1
  allows exactly two) or an `N`-way unroll per interval. Passing `m` once lets
  the caller decide; the geometry is a single point regardless.

## Consequences

- The multi-surface dispatch is unchanged in shape; only the per-finder
  contract widened from `uint` to `vec4`.
- An endpoint root is detected by an EXACT zero of the true endpoint value, so
  a near-tangency that merely makes `F` small is not mistaken for a root.
  Locked by the `cases.mjs` cases "dyadic endpoint root", "clip-boundary
  roots", "clip-boundary double root", "dyadic double root" and "cone apex
  near-miss (no endpoint phantom)", plus the `bisector-cases.mjs` case "lower
  endpoint is a root (f(a)=0)".
- Endpoint values are exact for `equidistant`/`chebyshev-lobatto` (endpoints
  are nodes, so `b_0`/`b_N` are the sampled `f(a)`/`f(b)`); for `chebyshev`
  (endpoints reconstructed) `f(a)`/`f(b)` is evaluated directly, at the cost of
  two extra evaluator calls per interval. Multiplicity beyond the end
  coefficient still uses the reconstructed interior coefficients, so a multiple
  endpoint root on `chebyshev` may under-report its multiplicity.
- Even-multiplicity **interior** roots (tangency not on a subdivision point)
  are now handled by the sub-tolerance emission (ADR-0003): a branch that
  survives subdivision down to the tolerance emits its lower endpoint + 1 ULP with the
  classifier's sign count as multiplicity. The endpoint machinery here is
  unchanged.
