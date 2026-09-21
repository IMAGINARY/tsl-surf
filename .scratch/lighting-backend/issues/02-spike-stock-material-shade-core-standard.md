# 02: Spike — prove stock-material shadeCore on Standard

**What to build:** A spike answering whether a stock standard node material can be driven inside a self-contained shade `Fn` — function-local lighting, hit geometry passed in, material channels as arguments — rendering Standard correctly against the reference sphere. Deliverable is knowledge plus a minimal prototype, an inspected WGSL dump, and a written go/no-go with the fallback spelled out.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A shade `Fn` built from a stock standard node material renders the standard surface matching the reference sphere (overlay diff).
- [ ] Generated WGSL inspected: the lighting context and lights node build inside a nested `Fn`; geometry overrides accept `Fn` parameter nodes; property-node assignments inside the `Fn` emit valid writes; LUT reads remain valid in the loop-called `Fn`.
- [ ] Material property globals do not corrupt output alpha (fragment-node path).
- [ ] Written go/no-go. On no-go, the fallback (per-model override lists plus channel specs behind the same seam) is documented.
