# 03: Adopt stock-material reuse for Standard

**What to build:** Standard renders through the stock-material `shadeCore` as the primary path. Per-surface shade functions call the shared core with the surface's values; the intermediate shade struct and the outside-dispatch lighting read are removed; compositing happens inside the contributor branch. Design invariants are updated.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Standard renders correctly against the reference sphere; opaque and translucent compositing and depth are unchanged.
- [ ] The shade struct and the outside-dispatch lighting read are gone; lighting is evaluated per hit inside the contributor branch via the function.
- [ ] AGENTS.md invariants updated: the core is three-lighting-free; the shade-`Fn` contract is recorded; the function-local-state rule replaces the outside-dispatch rule.
- [ ] `npm test`, `npm run build`, and `npm run test:gpu` are green.
