# 03: Approximate surface normal at higher-multiplicity components (EXPERIMENTAL)

**What to build:** A per-hit surface normal for a component of multiplicity
`m >= 2` (e.g. `F = (x^2-y^2+z^2)^m`) that stays well-defined where `∇F` is
zero or numerically noise. Use an **offset gradient**: evaluate `∇F` at a
point a step `δ` off the surface, `p + δ·d`, with `δ` chosen so `|∇F|` clears
the f32 noise floor, and take its normalized direction.

**Experimental:** An unproven heuristic. Because a multiplicity-`m` component
is locally `F = G^m`, `∇F = m·G^{m-1}·∇G`, so the _direction_ is `±∇G` (the
true normal) for every `m` — only the magnitude collapses as `G → 0`. The
usable `δ` window is `[δ_min, δ_max]` with `δ_min ≈ ε^{1/(m-1)}` (noise floor)
and `δ_max` the smoothness/curvature radius; it narrows as `m` grows and may
vanish. Prototype and measure before any shading-path integration.

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

- [ ] Basic-renderer prototype over `(x^2-y^2+z^2)^k` for `k = 2, 3, 4`:
      the shaded normal has no gradient-noise speckle; record the usable `δ`
      range (and the largest `k` with `δ_min <= δ_max`) per `k`.
- [ ] Decision recorded: adopt the multi-scale offset gradient, or fall back
      to the exact-at-point Hessian for `m = 2`, or declare the numerical
      limit (with the measured max `m` at f32).
- [ ] If adopted: the simple cone `x^2-y^2+z^2` is unchanged, and the
      reference-sphere comparison is unaffected.
- [ ] `npm test`, `npm run build`, and `npm run test:gpu` are green.

## Example / repro

- Basic renderer, equation `(x^2-y^2+z^2)^k`, `k = 2, 3, 4`. `k = 2` already
  shades cleanly today (the `nextUp(a)` offset leaves `∇F = 2G∇G ≠ 0`); the
  residual failures are the larger `k` and any hit where the single
  near-surface offset lands `∇F` in the f32 noise floor. Record the first
  concrete failing `(k, ray/region)` found during the prototype as the
  regression case.

## Idea (from session, experimental)

Key identity: `F = G^m` ⇒ `∇F = m·G^{m-1}·∇G` (direction `±∇G`, magnitude
collapses). `nextUp(a)` already exploits this implicitly; this ticket makes it
explicit and adaptive. Algorithm sketch (unrolled, first derivatives only):

```
g = ∇F(p)
if |g| < thr:
  best = g
  for j in 1..J:                     # 2-3 fixed scales
    gj = ∇F(p + δ_j * d)             # d = ray direction
    best = (|gj| > |best|) ? gj : best
  g = best
n = normalize(g)
```

with `|∇F(p')| ≈ m · |G(p')|^{m-1} · |∇G|` and `G(p') ≈ δ·(∇G·d)`. Pick the
largest `|∇F|` because the direction is `δ`-invariant and only the
conditioning differs. Tie `δ_j` to the local hit scale (the sub-tolerance
interval width / tolerance) so it is resolution-correct.

## Alternatives considered (from session)

- Hessian, `m = 2` only: `H = 2∇G∇Gᵀ` is rank-1; the normal is its dominant
  eigenvector (or any nonzero `H·d`). Exact on the surface, but needs second
  derivatives and vanishes for `m >= 3`.
- `m`-th order derivative tensor: general `m`, impractical in a shader.
- Derivative-free direction search over probe directions `u_i`
  (`F(p+δu) ≈ δ^m (∇G·u)^m`): any `m`, costlier, sign-ambiguous for even `m`.

## Caveat

An isolated singular point (the _simple_ cone's apex) has **no unique normal** —
a genuine corner, not a numerical artifact, and not fixable by any of these.
