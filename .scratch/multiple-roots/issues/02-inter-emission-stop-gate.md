# 02: Gate every emission on the stop flag

**What to build:** Once an emission reports stop (opacity saturation — `onRoot`
returns true), no further `onRoot` runs for that fragment. The sub-tolerance
per-surface loop currently ignores the flag: it keeps emitting lower surface
indices after a higher-index surface has already returned true, so a saturated
fragment can emit (and shade/composite) hits it should skip.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each `onRoot` call in the sub-tolerance per-surface loop is gated on the
      accumulated stop flag (`stop.not()`), so once it is set no further
      emission runs.
- [ ] Existing behaviour is unchanged when nothing saturates, and a `firstOnly`
      traversal stops after exactly one root.
- [ ] `npm test`, `npm run build`, and `npm run test:gpu` are green.

## Example (confirmed)

Two coincident sub-tolerance surfaces, both with a double root at `x = 0.3`:

```
surfaces: [ { src: "(x-0.3)^2", degree: 2 }, { src: "(x-0.3)^2", degree: 2 } ]
origin: [0, 0, 0], dir: [1, 0, 0], firstOnly: true
```

Expected: one hit (stop after the first). Current GPU harness output: **two
hits** — `t = 0.3000` on surface 1, then `t = 0.3000` on surface 0. The loop
visits surfaces highest-index first and emits surface 0 after surface 1 has
already reported stop.

## Hints (from this session)

- The loop is the `for (let i = K - 1; i >= 0; i--)` over surfaces in the
  sub-tolerance branch of `traverseIntervals` (reverse surface order, matching
  the last-contributor-wins tie-break).
- The parser/renderer treats the stop flag as "opacity saturated"; compositing
  after saturation contributes weight `0`, so today the extra hits are wasted
  shading, not a visible error — but they must not be emitted.
- Consistency: the terminal branch emits a lower-endpoint root and then an
  upper-endpoint root; it should honour the flag too. The existing
  `clip-boundary roots` `firstOnly` case already stops after one root, so
  verify (and gate) rather than assume it is broken.
