// Shared GPU bisector-Fn test-case definitions: pure data, no three imports.
// Used by the browser page (test/gpu/bisector-page.ts, builds and runs the
// production bisector on the GPU) and by the node-side runner
// (test/gpu/run.mjs, asserts the readback).
//
// Unlike cases.mjs (full intersector), these cases call makeBisector
// DIRECTLY on a bracket of a scalar f(t): they pin the Fn wrapper's
// behaviour — function-local state, the runtime Loop, and the tolerance
// early-stop.

/**
 * Each case: scalar f(t) (a JS function over a TSL float node, wrapped in a
 * Fn by the page), the bracket [a,b] (must contain exactly one sign change),
 * early-stop tolerance, and the expected refined t.
 */
export const BISECTOR_CASES = [
  {
    name: "linear t - 0.3",
    f: (t) => t.sub(0.3),
    a: 0,
    b: 1,
    tolerance: 1e-5,
    want: 0.3,
    tol: 1e-3,
  },
  {
    name: "cubic t^3 - t - 0.5",
    f: (t) => t.mul(t).mul(t).sub(t).sub(0.5),
    a: 1,
    b: 2,
    tolerance: 1e-5,
    // real root of t^3 - t - 0.5 in [1,2] ≈ 1.19148788
    want: 1.19148788,
    tol: 1e-3,
  },
  {
    name: "coarse tolerance stops early within bracket",
    f: (t) => t.sub(0.3),
    a: 0,
    b: 1,
    tolerance: 0.5,
    // first midpoint 0.5: bracket [0, 0.5] has width 0.5 ≤ tolerance, so
    // the loop breaks after one halving and returns 0.25 (mid of [0,0.5]).
    want: 0.25,
    tol: 1e-6,
  },
  {
    // Lower endpoint is a double root (f(0) = 0), so the old v0-anchored
    // bisector read f(a) = 0 as "always straddling" and returned the lower
    // endpoint. The single interior root 0.5 must still be found by the
    // upper-anchored version, which never reads f at the lower endpoint.
    name: "lower endpoint is a root (f(a)=0)",
    f: (t) => t.mul(t).mul(t.sub(0.5)),
    a: 0,
    b: 1,
    tolerance: 1e-5,
    want: 0.5,
    tol: 1e-3,
  },
];
