import {
  heapLevel,
  heapNext,
  type RootFinder,
  type RootFinderConfig,
  type Vec3,
  type Vec3Ops,
} from "./index";

export const arrayVec3: Vec3Ops<Vec3> = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (s, v) => [s * v[0], s * v[1], s * v[2]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
};

/**
 * CPU adapter for the intersection finder. Runs the same algorithm the TSL
 * adapter emits — same sign-count rule, same 11-step bisection, same
 * heap-index DFS — so `npm test` exercises the shader's real logic.
 */
export function buildRootFinderCPU(
  cfg: RootFinderConfig<Vec3>,
): RootFinder<Vec3, number, boolean> {
  const { degree: N, nodes: li, B, B3, vec3 } = cfg;
  const maxSteps = cfg.maxSteps ?? Math.min(N * 8, 80);

  // number of sign changes of F(ray(·)) on (a,b) via Bernstein interpolation
  const nsign = (
    F: (p: Vec3) => number,
    ray: (t: number) => Vec3,
    a: number,
    b: number,
  ): number => {
    const range = b - a;
    const samples = li.map((l) => F(ray(a + range * l)));
    // poly = B * samples  (Bernstein coefficients on [a,b])
    const poly = B.map((row) =>
      row.reduce((acc, c, j) => acc + c * samples[j], 0),
    );
    let cnt = 0;
    for (let k = 1; k <= N; k++)
      cnt += Math.abs(Math.sign(poly[k]) - Math.sign(poly[k - 1])) / 2;
    return cnt;
  };

  // bisection refinement of a bracketed root
  const bisectf = (
    F: (p: Vec3) => number,
    ray: (t: number) => Vec3,
    a: number,
    b: number,
  ): number => {
    let x0 = a;
    let x1 = b;
    let v0 = F(ray(x0));
    let m = x0;
    for (let i = 0; i < 11; i++) {
      m = (x0 + x1) / 2;
      const vm = F(ray(m));
      if (Math.min(v0, vm) <= 0 && 0 <= Math.max(v0, vm)) {
        x1 = m;
      } else {
        x0 = m;
        v0 = vm;
      }
    }
    return m;
  };

  return {
    find(ray, F, opts, onHit) {
      const backToFront = opts.backToFront;

      // --- unit-sphere clip: S(r) = |r|^2 - 1 sampled at t = -2, 0, 2 ---
      const Sval = (t: number): number => {
        const r = ray(t);
        return vec3.dot(r, r) - 1;
      };
      const svals = [-2, 0, 2].map(Sval);
      const clipCoeff = (row: number): number =>
        B3[row].reduce((acc, c, j) => acc + c * svals[j], 0);
      const a0 = clipCoeff(0);
      const a1 = clipCoeff(1);
      const a2 = clipCoeff(2);
      const D = a1 * a1 - a2 * a0 * 4;
      if (D < 0) return;

      const sq = Math.sqrt(D);
      const denom = a2 * 2;
      const l = (-a1 - sq) / denom; // entering
      const u = (-a1 + sq) / denom; // leaving

      // --- DFS over the interval [l,u] using heap indices ---
      let id = 1;
      for (let step = 0; step < maxSteps && id > 0; step++) {
        const s = heapLevel(id);
        const rangeLU = u - l;
        // back-to-front (translucent) vs front-to-back (opaque) traversal
        const a = backToFront
          ? u - rangeLU * ((id + 1) / s - 1)
          : l + rangeLU * (id / s - 1);
        const b = backToFront
          ? u - rangeLU * (id / s - 1)
          : l + rangeLU * ((id + 1) / s - 1);

        const cnt = nsign(F, ray, a, b);
        if (cnt > 0.5 && cnt < 1.5) {
          const t = bisectf(F, ray, a, b);
          onHit(t, ray(t));
          // translucent: continue DFS; opaque: stop
          id = backToFront ? heapNext(id) : 0;
        } else if (cnt < 0.5) {
          id = heapNext(id);
        } else {
          id = id * 2; // subdivide: visit first child
        }
      }
    },
  };
}
