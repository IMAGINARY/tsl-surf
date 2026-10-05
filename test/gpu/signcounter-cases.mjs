// Shared GPU sign-counter-Fn test-case definitions: pure data, no three
// imports. Used by the browser page (test/gpu/signcounter-page.ts, builds
// and runs the production sign counter on the GPU) and by the node-side
// runner (test/gpu/run.mjs, asserts the readback).
//
// Unlike cases.mjs (full intersector), these cases call makeSignCounter
// DIRECTLY on an interval of a scalar f(t): they pin the Fn wrapper's
// behaviour and the Bernstein sign count itself — exact for polynomials of
// degree ≤ N, heuristic above.

/**
 * Each case: scalar f(t) (a JS function over a TSL float node, wrapped in a
 * Fn by the page), interpolation degree N and node family, the interval
 * [a,b], and the expected sign-change count. The count is exact when f is
 * a polynomial of degree ≤ N (the Bernstein interpolant IS f), so the
 * polynomial cases assert exact integers; the sin case asserts the
 * classifier's count on a known transcendental.
 */
export const SIGNCOUNTER_CASES = [
  {
    name: "quadratic two roots, N=2 equidistant",
    // (t-0.25)(t-0.75) = t^2 - t + 0.1875: two roots in [0,1]
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 2,
    nodeType: "equidistant",
    a: 0,
    b: 1,
    want: 2,
  },
  {
    name: "quadratic no root on half interval, N=2 equidistant",
    // same quadratic on [0, 0.5]: only the t=0.25 root lies inside
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 2,
    nodeType: "equidistant",
    a: 0,
    b: 0.5,
    want: 1,
  },
  {
    name: "quadratic root-free interval, N=2 equidistant",
    // same quadratic on [0.3, 0.7]: between the roots, no sign change
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 2,
    nodeType: "equidistant",
    a: 0.3,
    b: 0.7,
    want: 0,
  },
  {
    name: "cubic three roots, N=3 equidistant",
    // t(t-0.5)(t-1) = t^3 - 1.5t^2 + 0.5t on [−0.1, 1.1]: all three roots
    f: (t) => t.mul(t).mul(t).sub(t.mul(t).mul(1.5)).add(t.mul(0.5)),
    degree: 3,
    nodeType: "equidistant",
    a: -0.1,
    b: 1.1,
    want: 3,
  },
  {
    name: "quadratic two roots, N=2 chebyshev",
    // node family must not change the exact count for degree ≤ N
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 2,
    nodeType: "chebyshev",
    a: 0,
    b: 1,
    want: 2,
  },
  {
    name: "quadratic two roots, N=2 chebyshev-lobatto",
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 2,
    nodeType: "chebyshev-lobatto",
    a: 0,
    b: 1,
    want: 2,
  },
  {
    name: "quadratic exact at HIGHER degree N=4",
    // interpolating a degree-2 polynomial through 5 nodes still yields the
    // polynomial itself: count stays exact
    f: (t) => t.mul(t).sub(t).add(0.1875),
    degree: 4,
    nodeType: "equidistant",
    a: 0,
    b: 1,
    want: 2,
  },
  {
    name: "sin sheet, N=8 equidistant (heuristic)",
    // sin(3t) - 0.5 on [0, 2]: roots at asin(0.5)/3 ≈ 0.1745 and
    // (π−asin(0.5))/3 ≈ 0.8727, next root at (2π+asin(0.5))/3 ≈ 2.2689 > 2.
    // The degree-8 interpolant classifies the two true roots.
    f: (t) => t.mul(3).sin().sub(0.5),
    degree: 8,
    nodeType: "equidistant",
    a: 0,
    b: 2,
    want: 2,
  },
  {
    name: "zero coefficient skipped, N=2 equidistant",
    // 2t^2 - 2t + 1 has Bernstein coefficients [1, 0, 1] on [0,1]: a zero
    // between equal signs is NOT a sign change (Descartes convention). The
    // old pairwise-difference count returned 1 here.
    f: (t) => t.mul(t).mul(2).sub(t.mul(2)).add(1),
    degree: 2,
    nodeType: "equidistant",
    a: 0,
    b: 1,
    want: 0,
  },
];
