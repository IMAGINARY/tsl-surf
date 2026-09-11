# Multi-surface rendering via nsign-sum isolation

The renderer grows from one implicit surface to a union of K surfaces
(`F₁…F_K`), each with its own expression and front/back material, all
ray-traced in one shared box-local space. The root finder keeps its single
existing DFS traversal; multi-surface support comes from changing what the
per-interval sign count means: instead of one polynomial's Bernstein sign
count, each DFS interval computes `cnt = Σᵢ nsignᵢ(a,b)` over all surfaces
and records the last surface index whose count was positive. `cnt == 0`
prunes, `cnt == 1` isolates a root of the contributing surface (bisect that
one), `cnt > 1` descends.

## Considered Options

- **K-cursor front-most scheduler.** Each surface walks its own cursor over
  the ray's interval tree; a scheduler descends the smallest-left-edge
  unresolved interval across all surfaces, with a two-phase cursor (isolate
  while count > 1, flip to bisection at count == 1, freezing the reference
  sign). Rejected: correct and efficient, but a large implementation step —
  K cursors, per-cursor phase state, the scheduler itself, and a per-degree
  evaluator cache to amortize the duplicated sign-count subgraphs. Too much
  machinery to land before the multi-surface plumbing (UI, materials,
  persistence) even exists.

- **K independent finders, merge hits after.** Each surface isolates and
  bisects independently, then the K root streams are merged front-to-back.
  Rejected: merging needs either a cheap-but-wrong left-edge ordering
  (mis-orders overlapping ready intervals from different surfaces, breaking
  front-to-back transparency) or an exact-but-wasteful
  bisect-all-then-pick-min (K bisections per emitted root). Neither is clean.

- **nsign-sum over the union (chosen).** One DFS, one interval at a time;
  the per-interval classification sums the K Bernstein sign counts. The DFS
  order is already front-to-back, so hits emit in the right order with no
  merge step at all. The contributing-surface index makes `cnt == 1`
  intervals attributable: bisection and shading run on that surface only.
  All K-sum logic lives in closures inside `finder.find`; the DFS traversal
  (`traverse.ts`) is untouched, and there are no cursors, phases, or
  scheduler state.

## Consequences

- **Front-to-back falls out structurally.** DFS visits intervals in
  near-to-far order and the sum never reorders them, so transparent
  compositing is correct without any merge heuristic.
- **Performance: isolation behaves like one polynomial of degree ΣNᵢ.**
  The summed count over-counts sign changes versus any single surface, so
  the DFS descends deeper than K independent finders would — the union is
  classified like a degree-`ΣNᵢ` object. Accepted for v1 (make it work
  first); a future optimization can revisit per-surface cursors if this
  hurts in practice.
- **`cnt == 1` attribution is exact.** Because counts are non-negative, a
  sum of exactly 1 means precisely one surface has count 1 and the rest 0 —
  the stored contributor index unambiguously picks the polynomial to
  bisect. Bisection still refines on the true Fᵢ.
- **Overlapping/tangent surfaces at sub-tolerance width resolve in reverse
  surface order** (the last contributor with a positive count wins the
  dispatch). Degenerate but safe; no special tangency handling in v1.
- **Mixed degrees are fine.** Each `nsignᵢ` is unrolled independently with
  its own Nᵢ/nodes/B matrix, so surfaces of different degrees (including
  per-surface `approxDegree` fallbacks) sum without interaction.
- **K is a build-time constant** (structural change on add/remove), with no
  cap; shader size grows with K and the prototype accepts that the shader
  eventually stops compiling.
- **The runtime-loop story is unchanged.** Still exactly two runtime loops
  (DFS + bisection); the bisector keeps `maxIterations` as its build-time
  bound and `tolerance` as its value-level early stop. Everything
  degree-dependent stays unrolled in JS (AGENTS.md invariant 1).
- **Definitions and parameters are global**: one shared def block parsed
  once, visible to every surface, built/differentiated/compiled once;
  surfaces share the parameter namespace.
- **Persistence is versioned and delete-on-mismatch**: stored settings
  carry a `version`; a missing or mismatched version deletes the stored
  blob with a user-facing notice (no migration of pre-version data).
