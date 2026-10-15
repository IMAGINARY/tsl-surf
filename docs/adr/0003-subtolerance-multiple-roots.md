# Sub-tolerance multiple-root emission

The DFS isolates roots by the Bernstein sign count over each interval
(ADR-0001) and bisects the isolated root. A **simple** root is isolated as a
`cnt == 1` interval and refined. A **multiple** root, or a cluster the
classifier cannot separate, keeps `cnt ≥ 2` and the DFS subdivides it
forever: no child interval ever reaches `cnt == 1`, so the branch descends
until it is narrower than the tolerance. Before this decision that terminal
interval was silently dropped, so an interior tangency (an even-multiplicity
root not on a subdivision point) vanished. ADR-0002 handled the special case
of tangency landing exactly on an interval endpoint; this ADR handles the
general interior case.

## Decision

The sub-tolerance handling in `traverseIntervals`
(`src/rt/intersect/traverse.ts`) short-circuits to emission **only for
`cnt ≥ 2`**:

- For every surface whose classifier reports `cnt ≥ 2`, the **lower endpoint
  advanced by one ULP** (`nextUp(a)` — the representable float strictly inside
  `[a, b]` closest to the near edge) is reported once via
  `onRoot(nextUp(a), surfaceIndex, cnt)` — `cnt` is the multiplicity. Not the
  midpoint, and not `a` itself: `nextUp` is scale-correct (a constant epsilon
  would fall below the local float precision for large `|a|`) and keeps the hit
  strictly inside the interval.
- Surfaces are visited **highest index first** (`i` from `K-1` down to `0`),
  matching the last-contributor-wins tie-break of the multi-surface dispatch:
  coincident sub-tolerance roots composite in reverse surface order.
- A `cnt ≤ 1` sub-tolerance interval does **not** short-circuit. It falls
  through to the normal terminal branch, which emits its endpoint roots and
  refines an isolated simple root (at a sub-tolerance width the bisector
  returns the midpoint). This is essential: a parent just above the tolerance
  can split two roots into two `cnt == 1` children just below it; if those were
  also short-circuited and only `cnt ≥ 2` emitted, both simple roots would be
  dropped.

The sign count `cnt` of a pure multiple root equals its multiplicity
(`(x-c)^2 → cnt = 2`, `(x-c)^3 → cnt = 3`), which is why it doubles as the
reported multiplicity.

## Considered Options

- **Drop sub-tolerance intervals (status quo).** Rejected: interior
  even-multiplicity roots are real surface hits and must render.
- **Refine anyway.** Rejected: there is no sign change to bracket a root, so
  bisection has nothing to converge — the near edge of the interval is within
  the tolerance by construction.
- **Short-circuit every sub-tolerance interval, emitting only `cnt ≥ 2`.**
  Rejected: a simple root (`cnt == 1`) whose interval became sub-tolerance by a
  sibling-forced subdivision is then never refined, so it is dropped — large
  regions of a surface with close roots disappear, and the loss grows with the
  tolerance. Only `cnt ≥ 2` short-circuits; `cnt ≤ 1` falls through to
  refinement.
- **Emit once for the winning contributor (highest index) only.** Rejected:
  each surface's surface is a distinct coloured layer, so every contributor
  with a root in the interval must emit.

## Consequences

- **Multiple interior roots now render.** Locked by the `cases.mjs` cases
  "interior double root (off-dyadic)" and "interior triple root
  (off-dyadic)".
- **A multiple root, a tight cluster of simple real roots and a near-axis
  complex conjugate pair are indistinguishable.** The Bernstein sign count is
  only an *upper bound* on the number of real roots: a positive but
  sign-cancelling interval (a dip that does not cross zero) reports `cnt ≥ 2`
  yet has no real root, and a sub-tolerance pair of simple roots reports
  `cnt == 2` but is one point with multiplicity two. The traversal cannot tell
  these apart, so it emits a single point (the lower endpoint + 1 ULP) with the
  sign-count multiplicity.
  The geometry is a single point regardless; this is the accepted resolution
  limit.
- **The reported `t` is the lower endpoint + 1 ULP for `cnt ≥ 2`, or the
  bisector's midpoint for `cnt == 1`** — both within the tolerance of the true
  root. The app composites once and ignores the multiplicity.
- **No new runtime loop.** The emission is a JS-unrolled loop over the K
  surfaces inside the existing DFS (AGENTS.md invariants 1–2); classification
  is now also run on the terminal sub-tolerance interval instead of being
  skipped.