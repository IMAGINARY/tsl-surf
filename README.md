# TSL Surf

Real-time ray tracer for **implicit surfaces** `f(x, y, z) = 0`, running
entirely in a fragment shader written with Three.js' node system (**TSL**) on
**WebGPU** (with automatic WebGL2 fallback). Algebraic (polynomial) surfaces
are rendered exactly; arbitrary non-polynomial expressions (`sin(x)`, `1/x`,
`x^a`, …) are approximated by a fixed-degree polynomial interpolant along each
ray.

The intersection algorithm isolates roots along each camera ray using
Bernstein sign counting (Descartes' rule) with a binary-subdivision search,
refined by bisection.

![default cubic](docs/example.png)

## Quick start

```bash
npm install
npm run dev        # Vite dev server
npm run build      # type-check + production build
npm test           # headless CPU tests for the math/parser (no GPU needed)
npm run test:gpu   # GPU tests (headless Chrome; slower)
```

Requires a browser with WebGPU or WebGL2. A GPU is only needed to _see_ the
result; the algorithm/parser logic is unit-tested on the CPU (`npm test`).

## Using the app

Type an equation for the surface `f(x, y, z) = 0` in the input box.

- **Variables:** `x`, `y`, `z`. Any other letter (`a`, `b`, `t`, …) becomes a
  **live parameter** with its own slider.
- **Sub-expressions:** prefix the equation with `name = expr;` definitions to
  name reusable parts, e.g. `n=6; x^n + y^n + z^n - 1` or
  `p=x^2+y^2; p+z^2-1`. Definitions see earlier definitions, the variables and
  parameters; unknown names stay parameters. The names `x`, `y`, `z`,
  redefinition and self-reference (`a=a+1`) are errors. Each definition is
  evaluated once per shader invocation, no matter how often it is used.
- **Operators:** `+ - * / ^`, unary minus, parentheses. Multiplication must
  always be explicit: `4*a`, `2*(x+1)`, `x*y*z`. Juxtaposition (`4a`, `x x`) is
  a syntax error, and a bare multi-letter name like `xyz` is one parameter.
- **Partial derivatives:** `diff(expr, var)` differentiates `expr` with respect
  to `x`, `y` or `z` (e.g. `diff(x^2+y^2+z^2, x)` is `2*x`). It is evaluated
  symbolically while the expression is parsed, so the result is an ordinary
  expression: a polynomial stays polynomial (its degree drops by one) and a
  general expression stays general. Nest the calls for higher order:
  `diff(diff(x^3, x), x)` is `6*x`. Sub-expression references are expanded
  before differentiating, and `diff` on its own is still a normal parameter
  name.
- **Polynomials** are exact: division by constants/parameters (`x/2`, `x/a`),
  `^` with non-negative integer literal exponents, and math functions on
  constant/parameter arguments (`sin(a)`, `sqrt(a*a+1)`) keep a well-defined
  total degree that drives the root isolation.
- **Everything else also works**, but is _approximated_: division by `x/y/z`
  (`1/(1+x^2)`), functions on variables (`sin(x)`, `tanh(x*y)`), and `^` with
  non-integer or parameter exponents (`x^0.5`, `x^a` — undefined for negative
  bases). The renderer then samples the expression at the interpolation nodes
  and classifies the degree-N polynomial through those samples instead.
  Bisection still refines roots on the true expression, but the _sign count_
  comes from the approximant and can miss narrow or highly oscillatory
  features — raise the _approximation degree_ (default 8) in the
  _Material & algorithm_ panel if that happens.
- Invalid input shows an inline message and keeps the last valid surface.

Controls: **drag** to orbit (trackball), scroll to dolly, right-drag to pan;
`zoom` scales the surface itself (it evaluates `f(point/zoom)`, so the surface
grows by `zoom`); `opacity` below ~0.99 turns
the surface translucent; the _Material & algorithm_ panel exposes base
color/metalness/roughness, two-sidedness, the interpolation node type, and the
approximation degree used for non-polynomial expressions. Available
interpolation node types: `equidistant`, `chebyshev` (Gauss-Chebyshev
interior nodes), and `chebyshev-lobatto` (Chebyshev--Lobatto nodes including
interval endpoints; the default). `chebyshev-lobatto` samples the interval
endpoints, so endpoint roots are exact (see ADR-0002); use `chebyshev` for a
purely interior Gauss-Chebyshev rule.

Examples to try: `n=6; x^n+y^n+z^n-1` (superellipsoid), `x^2+y^2+z^2+x*y*z-4*a`, `x^4+y^4+z^4-x^2-y^2-z^2+a` (with `a`
negative), `x^2+y^2+z^2-sin(a)`, and non-polynomial ones like
`sin(4*x)+y^2+z^2-0.5`, `x^2+y^2+tanh(3*z)-z` or `(x^2+y^2-0.3)/(z^2+0.1)-1`.

## Programmatic API

Besides the full app (`index.html` / `src/main.ts`), the repo ships a
self-contained renderer with a small public API: `BasicRenderer` does the
rendering and `BasicUI` wraps it in a sized DOM `div`. `basic.html` /
`src/basic-main.ts` is a complete, runnable example (equation box, color and
opacity controls, capture button).

```ts
import { BasicUI, cssToColor } from "./basic";

const ui = await BasicUI.createBasicUI({ equation: "x^2+y^2+z^2-1" });
document.body.append(ui.domElement);

ui.renderer.setPositiveColor(cssToColor("#b37a75"));
ui.renderer.setOpacity(0.8);
ui.renderer.setBackgroundColor(cssToColor("white"));
```

`ui.domElement` is absolutely positioned (`inset: 0`), so the element you
append it to must establish a positioning context (`position: relative` and
friends). Set `margin` directly on `ui.domElement` to space it within that
context, and `padding` to inset the rendered surface inside the element. The
canvas always fills the whole element (the padding box) regardless of padding;
padding only moves the surface inward, leaving the renderer background around
it. Both are read from the computed style every frame, so CSS transitions of
the padding animate the inset.

The renderer can snapshot and restore its state as versioned JSON:

```ts
const saved = ui.renderer.export(); // string; version "1"
ui.renderer.import(saved); // atomic; throws nothing, reports nothing
```

`validateState` is available without a renderer via
`BasicRenderer.validateState(value, base?)`, which returns a discriminated
result and mints a deep-readonly `ValidatedBasicRendererState`; `getState()`
and `setState()` read and apply such a value directly. `import` is atomic —
absent optional fields keep their current value, and a malformed document
leaves the renderer untouched.

Colors and rotations are plain three.js `Color` / `Quaternion` values — the
API intentionally exposes them rather than hiding them behind wrapper types.
Treat both as opaque: build colors from CSS strings with `cssToColor` and read
them back with `colorToCss`, leaving the three.js color API untouched.

## How it works

The surface is proxied by a bounding box (`BoxGeometry(2,2,2)`) rendered with
the live scene camera (a `PerspectiveCamera` driven by trackball controls).
All geometry lives in the fragment shader, in the box's local space — so
transforming the box transforms the surface:

1. **Ray** — each fragment of the box spawns a ray in box-local space: the
   camera position is mapped through the box's inverse world matrix
   (`modelWorldMatrixInverse`), and the direction points from there to the
   interpolated fragment position (`positionLocal`). Both come from
   renderer-synced TSL built-ins, so camera motion needs no uniform copies.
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
For a polynomial expression `N` is exact; for a general expression it is the
configurable approximation degree. Changing the **equation** or the
**approximation degree** recomputes `N`/nodes/`B` and rebuilds the material;
changing a **parameter/zoom/material** value only updates a uniform.

The `src/` tree is organized by concern: `expression/` (text → AST → TSL and
symbolic derivatives), `algorithm/` (Bernstein interpolation and matrices),
`rt/` (ray, clip, nsign, refine, traverse, finder, normal, shade, BRDF, lights, material params), plus `implicit-surface-node-material.ts` (the
ray tracer assembly), `renderer.ts`, `ui.ts`, and `main.ts`. Each
module carries doc comments; see `AGENTS.md` for the design invariants.

## Credits

Developed by [Christian Stussak](http://github.com/porst17) for IMAGINARY gGmbH.

## Funding

This project was made possible through the financial support of the following institutions:

- [Mathematisches Forschungsinstitut Oberwolfach (MFO)](https://www.mfo.de)
- [Max Planck Institute for Mathematics in the Sciences (MPI MiS)](https://www.mis.mpg.de)
- [Weierstrass Institute for Applied Analysis and Stochastics (WIAS), Leibniz Institute in Forschungsverbund Berlin e.V](https://www.wias-berlin.de)

## License

Licensed under the [MIT License](LICENSE).

© 2026 IMAGINARY gGmbH.
