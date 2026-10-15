# 01: Emit a multiple root that lands on a subdivision boundary once

**What to build:** A multiple root that coincides with a DFS subdivision point
(a dyadic point, or the clip midpoint) must produce exactly **one** hit. Today
the sub-tolerance multiple-root emission and the adjacent interval's emission
both fire for the same point, so a single multiplicity-`m` root becomes two
hits. This is a correctness double-count (two coincident contributions with the
same `t`), even where it is not visually obvious.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The example ray below yields exactly one root (multiplicity 4) at `t = 0`.
- [ ] No root is emitted twice across the boundary between two adjacent
      sub-tolerance intervals, nor between a sub-tolerance emission and the
      endpoint/refine emission of a neighbour (ownership consistent with
      ADR-0002 / ADR-0003).
- [ ] `npm test`, `npm run build`, and `npm run test:gpu` are green.

## Example (confirmed)

Single surface `(x^2-y^2+z^2)^2`, degree 4, ray `origin [0, 0, 0]`,
`dir [1, 0, 1]`. Along this ray `F = s^4`: one root at the apex `s = 0` of
multiplicity 4. `0` is the clip midpoint, hence a subdivision boundary at every
DFS level, so the two intervals adjacent to it (`[-δ, 0]` and `[0, δ]`) both
classify the root.

Current GPU harness output for this ray: **two hits**, `t = -0.0000` and
`t = +0.0000`. Expected: **one hit** (`mult = 4`).

## Hints (from this session)

- The endpoint machinery in `traverseIntervals` already solves the same
  "emit once" problem for endpoint roots: an interior dyadic point is emitted
  **once**, by the first NON-descending interval on the left spine, as that
  point's lower endpoint; the global upper endpoint is emitted by the
  rightmost-interval test (`id == 2*s - 1`). The sub-tolerance emission needs
  the analogous ownership rule.
- One candidate: skip a surface's sub-tolerance emission when the interval
  already owns a lower-endpoint root for that surface (its `multA > 0`) — the
  terminal branch emits that endpoint root.
- Location: the sub-tolerance branch reached only when
  `size < tolerance && cnt >= 2` (the `cnt <= 1` case deliberately falls
  through to the terminal/refine path; see ADR-0003).
