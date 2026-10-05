# 03: Adopt stock-material reuse for Standard

**What to build:** Standard renders through the stock-material `shadeCore` as the primary path. Per-surface shade functions call the shared core with the surface's values; the intermediate shade struct and the outside-dispatch lighting read are removed; compositing happens inside the contributor branch. Design invariants are updated.

**Blocked by:** 02

**Status:** ready-for-agent

- [x] Standard renders correctly against the reference sphere; opaque and translucent compositing and depth are unchanged.
- [x] The shade struct and the outside-dispatch lighting read are gone; lighting is evaluated per hit inside the contributor branch via the function.
- [x] AGENTS.md invariants updated: the core is three-lighting-free; the shade-`Fn` contract is recorded; the function-local-state rule replaces the outside-dispatch rule.
- [x] `npm test`, `npm run build`, and `npm run test:gpu` are green.

## Comments

**2026-09-22 — done (commit `e058458`).** `PhysicalOverrideBackend` deleted
(its inlined lighting is not branch-safe under in-branch compositing); the
channel-spec metadata removed as unused. Verified: opaque render, and
translucency (surface alpha 0.35 shows the back material through — front-to-back
premultiplied compositing intact). `npm test`, `npm run build`,
`npm run test:gpu` green.
