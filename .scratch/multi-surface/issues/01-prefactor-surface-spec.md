# 01: Prefactor — per-surface config container

**What to build:** Introduce a `SurfaceSpec` (expression text + degree info + a `MaterialParams`) and make `rebuild()` consume a _list_ of specs (currently always length 1). The surface config and material stop being singleton-shaped so later tickets have somewhere to put K surfaces. No behavior change: still exactly one surface, one finder, current isolate→bisection path, identical render.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `rebuild()` reads a list of surface specs (length 1 today) instead of one hardcoded expression/material
- [ ] Material lives on the spec, not as a lone global
- [ ] Rendering a single surface is unchanged (visual + `npm run test:gpu` green)
- [ ] No new UI; no multi-surface behavior yet
