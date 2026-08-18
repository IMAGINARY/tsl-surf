# TSL Surfer

Real-time ray tracer for **implicit algebraic surfaces** `f(x, y, z) = 0`, running
entirely in a fragment shader written with Three.js' node system (**TSL**) on
**WebGPU** (with automatic WebGL2 fallback).

The intersection algorithm isolates polynomial roots along each camera ray using
Bernstein sign counting (Descartes' rule) with a binary-subdivision search,
refined by bisection.

![default cubic](docs/example.png)

## Quick start

```bash
npm install
npm run dev        # Vite dev server
npm run build      # type-check + production build
npm test           # headless CPU tests for the math/parser (no GPU needed)
```

Requires a browser with WebGPU or WebGL2. A GPU is only needed to *see* the
result; the algorithm/parser logic is unit-tested on the CPU (`npm test`).

## Using the app

Type an equation for the surface `f(x, y, z) = 0` in the input box.

- **Variables:** `x`, `y`, `z`. Any other letter (`a`, `b`, `t`, …) becomes a
  **live parameter** with its own slider.
- **Operators:** `+ - * / ^`, unary minus, parentheses, and implicit
  multiplication (`4a`, `2(x+1)`, `xyz`).
- **Constraints (so a polynomial degree stays well-defined):**
  - Division only by constants/parameters — `x/2` and `x/a` are fine, `1/x` is not.
  - `^` exponents must be non-negative integer literals.
  - Math functions (`sqrt`, `sin`, `cos`, `tan`, `exp`, `log`, `abs`, `sign`,
    `floor`, `tanh`, … see `FUNCTIONS` in `src/expression/ast.ts`) are allowed
    but only on constant/parameter arguments (e.g. `sin(a)`, `sqrt(a*a+1)`),
    never on `x`, `y`, `z` — that would break the polynomial degree.
- Invalid input shows an inline message and keeps the last valid surface.

Controls: **drag** to rotate (with inertia); `zoom` frames the surface (the
visible region in surface space has radius `1/zoom`); `alpha` below ~0.99 turns
the surface translucent; the *Material & algorithm* panel exposes base
color/metalness/roughness, two-sidedness, and the interpolation node type.

Examples to try: `x^2+y^2+z^2+x*y*z-4*a`, `x^4+y^4+z^4-x^2-y^2-z^2+a` (with `a`
negative), `x^2+y^2+z^2-sin(a)`.

## How it works

The scene is a single full-screen quad; the Three.js camera does nothing but
draw it. All geometry lives in the fragment shader:

1. **Ray** — each pixel spawns a camera ray, oriented by a `mat3` uniform that
   the drag controller updates (not a Three.js camera).
2. **Clip** — the ray is intersected with the unit sphere by interpolating the
   clip quadric at `t = -2, 0, 2` and solving the quadratic, yielding an entry/exit
   interval `[l, u]`.
3. **Root isolation** — `[l, u]` is searched with a binary tree encoded by heap
   indices. In each sub-interval, `f` is sampled along the ray at the
   interpolation nodes, converted to the **Bernstein basis** via a precomputed
   matrix `B`, and the coefficient **sign changes** are counted: `1` → a root
   (refined by bisection, then shaded), `0` → discard, `≥2` → subdivide. Opaque
   surfaces stop at the first hit (front-to-back); translucent ones gather all
   hits back-to-front.
4. **Shading** — the analytic gradient `∇f` gives the normal; lighting reuses
   Three.js' own BSDF nodes. Layers are composited with premultiplied alpha.

The polynomial degree `N` determines everything else (node count, matrix `B`).
Changing the **equation** recomputes `N`/nodes/`B` and rebuilds the material;
changing a **parameter/zoom/material** value only updates a uniform.

The `src/` tree is organized by concern: `expression/` (text → AST → TSL and
symbolic derivatives), `algorithm/` (Bernstein interpolation and matrices),
`shading/` (BSDF, lights, normal, material params), plus `surface-node.ts` (the
ray tracer), `camera-rotation.ts`, `renderer.ts`, `ui.ts`, and `main.ts`. Each
module carries doc comments; see `AGENTS.md` for the design invariants.
