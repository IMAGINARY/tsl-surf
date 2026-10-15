// Shared GPU test-case definitions: pure data, no three imports. Used by the
// browser page (test/gpu/page.ts, builds and runs the finder on the GPU) and
// by the node-side runner (test/gpu/run.mjs, asserts the readback).

/** Max roots recorded per dispatch; readback stride is 1 + MAX_ROOTS * 6
 *  (t, point xyz, contributing surface index, root multiplicity). */
export const MAX_ROOTS = 8;
export const STRIDE = 1 + MAX_ROOTS * 6;
export const ROOT_SLOTS = 6;

/**
 * Each case: expression source (or `surfaces: [{src, degree}, …]` for a
 * multi-surface nsign-sum run), approximation degree, affine ray
 * ray(t) = origin + t * dir, and per-variant expectations. Traversal is
 * always front-to-back (near root first). `firstOnly` true = stop after the
 * first accepted root (opaque-surface behaviour); false = visit all roots.
 * A variant may add `bounds: { l?, u? }` to clamp the search interval on top
 * of the sphere clip (absent side = clip value). Each expected root may carry
 * `surface: i` to assert the contributing surface index.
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
        name: "finds both roots, front-to-back",
        firstOnly: false,
        // near root z=-0.5 first; bisection refines to 1e-5 tolerance (≤ 24
        // iters), f32 on GPU adds noise well below 1e-3
        roots: [
          { t: -0.5, tol: 1e-3 },
          { t: 0.5, tol: 1e-3 },
        ],
      },
      {
        name: "firstOnly stops at the front root",
        firstOnly: true,
        roots: [{ t: -0.5, tol: 1e-3 }],
      },
      {
        name: "l=0 bound drops the negative-t root",
        firstOnly: false,
        bounds: { l: 0 },
        // ray at origin along +z: sphere clip gives t∈[-1,1], roots ±0.5;
        // clamping l to 0 removes the t=-0.5 root
        roots: [{ t: 0.5, tol: 1e-3 }],
      },
      {
        name: "u=0 bound drops the positive-t root",
        firstOnly: false,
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
        firstOnly: false,
        // sin(3t)=0.5 at t = asin(0.5)/3 and t = (π-asin(0.5))/3;
        // front-to-back: smaller t first
        roots: [
          { t: Math.asin(0.5) / 3, tol: 1e-3 },
          { t: (Math.PI - Math.asin(0.5)) / 3, tol: 1e-3 },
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
        name: "finds both roots through def",
        firstOnly: false,
        roots: [
          { t: -0.5, tol: 1e-3 },
          { t: 0.5, tol: 1e-3 },
        ],
      },
      {
        name: "firstOnly stops at front root through def",
        firstOnly: true,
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
        name: "finds both roots through spatial def",
        firstOnly: false,
        // p=0.01 on the ray, p^2=1e-4, so z^2 = 0.2501-1e-4 = 0.25
        roots: [
          { t: -0.5, tol: 1e-3 },
          { t: 0.5, tol: 1e-3 },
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
        firstOnly: false,
        // same roots as "sin sheet": t = asin(0.5)/3 and (π-asin(0.5))/3
        roots: [
          { t: Math.asin(0.5) / 3, tol: 1e-3 },
          { t: (Math.PI - Math.asin(0.5)) / 3, tol: 1e-3 },
        ],
      },
    ],
  },
  {
    // Multi-surface nsign-sum: two DISJOINT offset balls r=0.3 centered at
    // x=∓0.4 (inside the unit clip sphere, with a gap so each isolating
    // interval has an unambiguous contributor). Ray along +x: ball 0 spans
    // x∈[-0.7,-0.1], ball 1 x∈[0.1,0.7] — four roots front-to-back,
    // attributed 0,0,1,1.
    name: "two balls (nsign-sum)",
    surfaces: [
      { src: "(x+0.4)^2+y^2+z^2-0.09", degree: 2 },
      { src: "(x-0.4)^2+y^2+z^2-0.09", degree: 2 },
    ],
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "finds 4 roots front-to-back with surface attribution",
        firstOnly: false,
        roots: [
          { t: -0.7, tol: 1e-3, surface: 0 },
          { t: -0.1, tol: 1e-3, surface: 0 },
          { t: 0.1, tol: 1e-3, surface: 1 },
          { t: 0.7, tol: 1e-3, surface: 1 },
        ],
      },
      {
        name: "firstOnly stops at the front root of ball 0",
        firstOnly: true,
        roots: [{ t: -0.7, tol: 1e-3, surface: 0 }],
      },
      {
        // Reversed ray (-x): front-to-back order flips both the roots and
        // the surface attribution (ball 1 is nearer along -x).
        name: "reversed ray flips order and attribution",
        firstOnly: false,
        dir: [-1, 0, 0],
        roots: [
          { t: -0.7, tol: 1e-3, surface: 1 },
          { t: -0.1, tol: 1e-3, surface: 1 },
          { t: 0.1, tol: 1e-3, surface: 0 },
          { t: 0.7, tol: 1e-3, surface: 0 },
        ],
      },
    ],
  },
  {
    // Overlapping balls (r=0.5 at x=∓0.4, sharing roots at x=∓0.1 along the
    // ray): at sub-tolerance width the overlapped roots resolve in REVERSE
    // surface order (last positive contributor wins the cnt==1 dispatch —
    // ADR-0001's accepted v1 limitation). Only order/attribution of the two
    // middle roots is asserted; the outer roots stay unambiguous.
    name: "two overlapping balls (last contributor wins)",
    surfaces: [
      { src: "(x+0.4)^2+y^2+z^2-0.25", degree: 2 },
      { src: "(x-0.4)^2+y^2+z^2-0.25", degree: 2 },
    ],
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "middle roots attribute in reverse surface order",
        firstOnly: false,
        roots: [
          { t: -0.9, tol: 1e-3, surface: 0 },
          { t: -0.1, tol: 1e-3, surface: 1 },
          { t: 0.1, tol: 1e-3, surface: 0 },
          { t: 0.9, tol: 1e-3, surface: 1 },
        ],
      },
    ],
  },
  {
    // Deep-subdivision regression: eight real roots, two of them only 2e-5
    // apart (0.55, 0.55002). The Bernstein count stays >=2 for the interval
    // holding the pair until it is narrower than their separation, so the DFS
    // descends past level 15 (measured max depth 17) — where the old float
    // `gets` saturated s at 2^15 and silently mis-computed the sub-interval.
    // The DFS subdivides until the interval narrows below the tolerance.
    name: "deep subdivision: close root pair",
    src: "(x+0.66)*(x+0.22)*(x-0.11)*(x-0.33)*(x-0.44)*(x-0.55)*(x-0.55002)*(x-0.77)",
    degree: 8,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "resolves the close pair past level 15",
        firstOnly: false,
        roots: [
          { t: -0.66, tol: 1e-3 },
          { t: -0.22, tol: 1e-3 },
          { t: 0.11, tol: 1e-3 },
          { t: 0.33, tol: 1e-3 },
          { t: 0.44, tol: 1e-3 },
          { t: 0.55, tol: 1e-3 },
          { t: 0.55002, tol: 1e-4 },
          { t: 0.77, tol: 1e-3 },
        ],
      },
    ],
  },
  {
    // Far-origin regression: the ray starts at z=1e4 (camera far from the
    // unit clip sphere). The naive sphere discriminant D = b² − c loses all
    // bits here (b² and c are ~1e8 while D ≤ 1) and used to collapse to
    // [l,u] = [b,b] (no roots). The robust perpendicular-foot clip keeps D
    // O(1), so both roots of the r=0.5 sphere are found. f32 point
    // reconstruction at |origin|~1e4 costs ~6e-4, hence the looser tolerance.
    name: "far origin (robust clip)",
    src: "x^2+y^2+z^2-0.25",
    degree: 2,
    origin: [0, 0, 1e4],
    dir: [0, 0, -1],
    variants: [
      {
        name: "finds both roots at far origin",
        firstOnly: false,
        roots: [
          { t: 9999.5, tol: 5e-3 },
          { t: 10000.5, tol: 5e-3 },
        ],
      },
    ],
  },
  {
    // Root exactly on an interior dyadic subdivision point (0.5 is the
    // midpoint of [0, 1]). Open-interval sign counting sees cnt == 0 in BOTH
    // adjacent children ([0, 0.5] has the root at its upper edge, [0.5, 1] at
    // its lower edge), so it is invisible to the old traversal. The endpoint
    // machinery emits it once, as the lower endpoint of [0.5, 1].
    name: "dyadic endpoint root",
    src: "(x-0.5)*(x-0.6)",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "finds the dyadic root and the interior root",
        firstOnly: false,
        roots: [
          { t: 0.5, tol: 1e-3, surface: 0, mult: 1 },
          { t: 0.6, tol: 1e-3, surface: 0, mult: 1 },
        ],
      },
      {
        name: "reversed ray keeps both roots",
        firstOnly: false,
        dir: [-1, 0, 0],
        // ray(s) = -s: roots at s = -0.6, -0.5 (front-to-back)
        roots: [
          { t: -0.6, tol: 1e-3, surface: 0, mult: 1 },
          { t: -0.5, tol: 1e-3, surface: 0, mult: 1 },
        ],
      },
    ],
  },
  {
    // Both roots lie exactly on the clip-sphere exit/entry (s = ±1 = the
    // global search interval endpoints). They have no sibling interval or
    // subtree to own them: the leftmost lower endpoint l is emitted as a
    // lower-endpoint root, and the global upper endpoint u by the rightmost
    // test.
    name: "clip-boundary roots",
    src: "x^2+y^2+z^2-1",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits both endpoints of the clip interval",
        firstOnly: false,
        roots: [
          { t: -1, tol: 1e-4, surface: 0, mult: 1 },
          { t: 1, tol: 1e-4, surface: 0, mult: 1 },
        ],
      },
      {
        name: "firstOnly stops at the near clip endpoint",
        firstOnly: true,
        roots: [{ t: -1, tol: 1e-4, surface: 0, mult: 1 }],
      },
    ],
  },
  {
    // Double root exactly on the global upper endpoint u = 1. Emitted once by
    // the rightmost-interval test with multiplicity 2 (trailing all-zero
    // Bernstein run).
    name: "clip-boundary double root",
    src: "(x-1)^2",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits u once with multiplicity 2",
        firstOnly: false,
        roots: [{ t: 1, tol: 1e-4, surface: 0, mult: 2 }],
      },
    ],
  },
  {
    // Double root exactly on the interior dyadic point 0.5. Open-interval
    // counting keeps cnt == 2 (tangent) at [0, 1] until the DFS reaches the
    // boundary; the endpoint machinery emits it once as [0.5, 1]'s lower
    // endpoint, multiplicity 2.
    name: "dyadic double root",
    src: "(x-0.5)^2",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits 0.5 once with multiplicity 2",
        firstOnly: false,
        roots: [{ t: 0.5, tol: 1e-3, surface: 0, mult: 2 }],
      },
    ],
  },
  {
    // Double root at x = 0.3, which is NOT a dyadic subdivision point of the
    // clip interval [-1, 1]. No child interval ever reaches cnt == 1, so the
    // DFS descends to the tolerance and emits the lower endpoint + 1 ULP once,
    // with the sign count (2) as multiplicity (ADR-0003).
    name: "interior double root (off-dyadic)",
    src: "(x-0.3)^2",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits 0.3 once with multiplicity 2",
        firstOnly: false,
        roots: [{ t: 0.3, tol: 1e-3, surface: 0, mult: 2 }],
      },
      {
        name: "reversed ray keeps the double root",
        firstOnly: false,
        dir: [-1, 0, 0],
        // ray(s) = -s: root at s = -0.3
        roots: [{ t: -0.3, tol: 1e-3, surface: 0, mult: 2 }],
      },
    ],
  },
  {
    // Triple root at x = 0.3 (off-dyadic). The sign count is 3, still >= 2, so
    // the DFS descends to the tolerance and emits the lower endpoint + 1 ULP
    // with multiplicity 3 — confirming cnt is the multiplicity, not a parity flag.
    name: "interior triple root (off-dyadic)",
    src: "(x-0.3)^3",
    degree: 3,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits 0.3 once with multiplicity 3",
        firstOnly: false,
        roots: [{ t: 0.3, tol: 1e-3, surface: 0, mult: 3 }],
      },
    ],
  },
  {
    // Two surfaces with the SAME off-dyadic double root: the sub-tolerance
    // branch emits once per surface, highest index first (reverse surface
    // order, matching the last-contributor-wins tie-break).
    name: "two coincident sub-tolerance roots (reverse surface order)",
    surfaces: [
      { src: "(x-0.3)^2", degree: 2 },
      { src: "(x-0.3)^2", degree: 2 },
    ],
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "emits surface 1 then surface 0",
        firstOnly: false,
        roots: [
          { t: 0.3, tol: 1e-3, surface: 1, mult: 2 },
          { t: 0.3, tol: 1e-3, surface: 0, mult: 2 },
        ],
      },
    ],
  },
  {
    // Near-tangency endpoint regression: F=(x^2-y^2+z^2)^2 vanishes only on
    // the cone; this ray runs at z=0.02 parallel to x, where
    // g = x^2 + 0.0004 > 0, so F > 0 everywhere and there is NO real root.
    // A loose endpoint-zero threshold reported the closest-approach point as
    // a phantom root (fattening the cone apex into a hyperboloid); the exact
    // endpoint-zero test rejects it.
    name: "cone apex near-miss (no endpoint phantom)",
    src: "(x^2-y^2+z^2)^2",
    degree: 4,
    origin: [0, 0, 0.02],
    dir: [1, 0, 0],
    variants: [{ name: "no roots", firstOnly: false, roots: [] }],
  },
  {
    // Two simple roots centred on a 2^-18 subdivision boundary (0.5 + 2^-17),
    // so a width-2^-17 parent (just above the 1e-5 tolerance) holds both with
    // cnt == 2 and splits them into two cnt == 1 children just below the
    // tolerance. Those must be refined, not dropped (the short-circuit applies
    // only to cnt >= 2).
    name: "close simple root pair (not dropped at tolerance)",
    src: "(x-0.50000762939453125)^2-0.000000000004",
    degree: 2,
    origin: [0, 0, 0],
    dir: [1, 0, 0],
    variants: [
      {
        name: "finds both roots",
        firstOnly: false,
        roots: [
          { t: 0.50000762939453125 - 0.000002, tol: 1e-3 },
          { t: 0.50000762939453125 + 0.000002, tol: 1e-3 },
        ],
      },
    ],
  },
];
