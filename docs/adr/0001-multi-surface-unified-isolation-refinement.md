# Multi-surface rendering with unified isolation/refinement

The renderer grows from one implicit surface to a union of K surfaces
(`F₁…F_K`), each with its own expression and front/back material, all
ray-traced in one shared box-local space. Rather than run K independent
isolate-then-bisect finders and merge their hit streams, we fold isolation and
refinement into a single subdivision process: each surface walks its own
cursor over the ray's interval tree, a front-most scheduler descends the
smallest-left-edge unresolved interval across all surfaces, and `onHit` fires
when a bracket is narrower than `tolerance`.

## Considered Options

- **K independent finders, merge hits after.** Each surface isolates to a
  sign-change bracket, bisects it, then the K root streams are sorted into
  front-to-back order. Rejected: merging needs either a cheap-but-wrong
  left-edge ordering (mis-orders overlapping ready intervals from different
  surfaces, breaking front-to-back transparency) or an exact-but-wasteful
  bisect-all-then-pick-min (K bisections per emitted root). Neither is clean.

- **Unified isolation/refinement (chosen).** One subdivision loop; per surface
  a two-phase cursor (isolate by sign count while > 1, flip to bisection the
  instant the count is 1, freezing the reference sign). Overlapping roots from
  different surfaces are never merged as values — they're disambiguated by
  descending until the intervals separate or fall below `tolerance`. This makes
  front-to-back ordering structural, not a scheduling policy, and collapses the
  old separate DFS and bisection runtime loops into one.

## Consequences

- **Two runtime loops become one.** The bisector's `Loop(maxIterations)` is
  absorbed into the subdivision depth; `maxIterations` as a separate bound goes
  away, leaving the DFS `maxSteps` as the single loop bound. Simplifies the
  structural-parameter story.
- **Front-to-back is provable.** Cross-surface hit order no longer depends on a
  merge heuristic, so transparent multi-layer compositing is correct wherever
  ordering is actually ambiguous.
- **Refine phase is cheaper than isolation.** Once a cursor flips to bisection
  it costs one midpoint sample per level instead of N+1 sign-count samples.
- **Tangency/crossing is degenerate but safe.** At sub-tolerance width with
  several surfaces still participating, all are emitted in surface order;
  termination is guaranteed by the existing tree-depth/step cap.
- **Degree work is shared per distinct degree**, not per surface: an evaluator
  factory caches the Bernstein sign-count subgraph on N and same-degree
  surfaces reuse it.
- **K is a build-time constant** (structural change on add/remove), with no
  cap; shader size grows with K and the prototype accepts that the shader
  eventually stops compiling.
- **Definitions and parameters are global**: one shared def block parsed once,
  visible to every surface, built/differentiated/compiled once; surfaces share
  the parameter namespace.
- **Persistence is versioned and delete-on-mismatch**: stored settings carry a
  `version`; a missing or mismatched version deletes the stored blob with a
  user-facing notice (no migration of pre-version data).
