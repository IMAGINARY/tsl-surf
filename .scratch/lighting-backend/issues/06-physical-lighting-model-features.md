# 06: All PhysicalLightingModel features

**What to build:** The physical backend supports every optional feature of the physical lighting model — clearcoat, sheen, iridescence, anisotropy, transmission, dispersion, retroreflection. Enabling a feature is structural and composes the property and geometry supplies that feature needs.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Each feature can be enabled and renders correctly against the stock physical material reference, or is explicitly documented as infeasible with rationale.
- [ ] Clearcoat includes its extra normal supply; features needing geometry (anisotropy tangents, transmission world position and backdrop) receive it.
- [ ] Enabling or disabling a feature triggers a structural rebuild; feature values are value-level.
- [ ] Feasibility limits documented (for example, transmission and dispersion sample the framebuffer; anisotropy needs tangents).
