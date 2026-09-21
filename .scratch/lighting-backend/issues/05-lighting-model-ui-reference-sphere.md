# 05: Lighting-model selector, per-model panel, model-aware reference sphere

**What to build:** UI to choose the lighting model, a material panel that shows the selected model's fields with the existing link toggles, and a reference sphere that uses the matching stock material so the side-by-side comparison stays valid. Switching models is structural.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] The model selector switches the backend; the render updates after a structural rebuild.
- [ ] The panel and link toggles bind to the selected model's properties.
- [ ] The reference sphere uses the matching stock material and tracks the front property set.
- [ ] Browser smoke passes (`data-status=rendered`, clean console).
