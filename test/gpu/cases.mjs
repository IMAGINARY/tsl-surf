// Shared GPU test-case definitions: pure data, no three imports. Used by the
// browser page (test/gpu/page.ts, builds and runs the finder on the GPU) and
// by the node-side runner (test/gpu/run.mjs, asserts the readback).

/** Max roots recorded per dispatch; readback stride is 1 + MAX_ROOTS * 4. */
export const MAX_ROOTS = 8;
export const STRIDE = 1 + MAX_ROOTS * 4;

/**
 * Each case: expression source, approximation degree, affine ray
 * ray(t) = origin + t * dir, and per-variant expectations. `backToFront`
 * true = translucent traversal (all roots, far first); false = opaque
 * (first root only). A variant may add `bounds: { l?, u? }` to clamp the
 * search interval on top of the sphere clip (absent side = clip value).
 */
export const CASES = [
  {
    name: "sphere",
    src: "x^2+y^2+z^2-0.25",
    degree: 2,
    origin: [0, 0, 0],
    dir: [0, 0, 1],
    variants: [
      {
        name: "translucent finds both roots, back-to-front",
        backToFront: true,
        // far root z=+0.5 first; bisection refines to 1e-5 tolerance (≤ 24
        // iters), f32 on GPU adds noise well below 1e-3
        roots: [
          { t: 0.5, tol: 1e-3 },
          { t: -0.5, tol: 1e-3 },
        ],
      },
      {
        name: "opaque stops at the front root",
        backToFront: false,
        roots: [{ t: -0.5, tol: 1e-3 }],
      },
      {
        name: "l=0 bound drops the negative-t root",
        backToFront: true,
        bounds: { l: 0 },
        // ray at origin along +z: sphere clip gives t∈[-1,1], roots ±0.5;
        // clamping l to 0 removes the t=-0.5 root
        roots: [{ t: 0.5, tol: 1e-3 }],
      },
      {
        name: "u=0 bound drops the positive-t root",
        backToFront: true,
        bounds: { u: 0 },
        roots: [{ t: -0.5, tol: 1e-3 }],
      },
    ],
  },
  {
    name: "sin sheet",
    src: "sin(3*x) - 0.5",
    degree: 8, // fallback approximation degree for a general expression
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "degree-8 interpolant finds both roots on [-1,1]",
        backToFront: true,
        // sin(3t)=0.5 at t = asin(0.5)/3 and t = (π-asin(0.5))/3;
        // back-to-front: larger t first
        roots: [
          { t: (Math.PI - Math.asin(0.5)) / 3, tol: 1e-3 },
          { t: Math.asin(0.5) / 3, tol: 1e-3 },
        ],
      },
    ],
  },
  {
    name: "def const radius",
    src: "r2=0.25; x^2+y^2+z^2-r2",
    degree: 2,
    origin: [0, 0, 0],
    dir: [0, 0, 1],
    variants: [
      {
        name: "translucent finds both roots through def",
        backToFront: true,
        roots: [
          { t: 0.5, tol: 1e-3 },
          { t: -0.5, tol: 1e-3 },
        ],
      },
      {
        name: "opaque stops at front root through def",
        backToFront: false,
        roots: [{ t: -0.5, tol: 1e-3 }],
      },
    ],
  },
  {
    name: "def spatial quartic",
    src: "p=x^2+y^2; p^2+z^2-0.2501",
    degree: 4,
    origin: [0.1, 0, 0],
    dir: [0, 0, 1],
    variants: [
      {
        name: "translucent finds both roots through spatial def",
        backToFront: true,
        // p=0.01 on the ray, p^2=1e-4, so z^2 = 0.2501-1e-4 = 0.25
        roots: [
          { t: 0.5, tol: 1e-3 },
          { t: -0.5, tol: 1e-3 },
        ],
      },
    ],
  },
  {
    name: "def reused in general expr",
    src: "k=3; sin(k*x) + sin(k*y) - 1",
    degree: 8,
    origin: [0, Math.asin(0.5) / 3, 0], // sin(3y)=0.5, so f = sin(3t)-0.5
    dir: [1, 0, 0],
    variants: [
      {
        name: "finds roots of sin(kx)=0.5 via def",
        backToFront: true,
        // same roots as "sin sheet": t = asin(0.5)/3 and (π-asin(0.5))/3
        roots: [
          { t: (Math.PI - Math.asin(0.5)) / 3, tol: 1e-3 },
          { t: Math.asin(0.5) / 3, tol: 1e-3 },
        ],
      },
    ],
  },
];
