import { If, Loop, abs, float, select, sign } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { TSLNode } from "../expression/compile-tsl";
import type { RootFinder, RootFinderConfig, Vec3Ops } from "./index";

type Vec3Node = Node<"vec3">;

export const nodeVec3: Vec3Ops<Vec3Node> = {
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  scale: (s, v) => v.mul(s),
  dot: (a, b) => {
    // Vec3Ops<T>.dot is typed number, but the TSL adapter only feeds the
    // result back into node arithmetic (never to JS); keep the node.
    return a.dot(b) as unknown as number;
  },
};

/**
 * TSL adapter for the intersection finder. Everything degree-dependent is
 * unrolled in JS (AGENTS.md invariant 1); only the DFS interval search is a
 * runtime Loop over TSL Vars. Control flow runs inside the caller's Fn body
 * (invariant 3): call `find` from within Fn(() => { ... }).
 */
export function buildRootFinderTSL(
  cfg: RootFinderConfig<Vec3Node>,
): RootFinder<Vec3Node, TSLNode, Node<"bool">> {
  const { degree: N, nodes: li, B, B3 } = cfg;
  const maxSteps = cfg.maxSteps ?? Math.min(N * 8, 80);

  // s = 2^floor(log2(id))  (heap-index level)
  const gets = (id: TSLNode): TSLNode => {
    const s = float(1.0).toVar();
    for (let i = 0; i < 15; i++) {
      If(s.mul(2.0).lessThanEqual(id), () => {
        s.assign(s.mul(2.0));
      });
    }
    return s;
  };

  // next DFS node in the binary heap
  const next = (id: TSLNode): TSLNode => {
    const r = id.add(1.0).toVar();
    for (let i = 0; i < 15; i++) {
      If(r.mod(2.0).equal(0.0), () => {
        r.assign(r.div(2.0).floor());
      });
    }
    If(r.equal(1.0), () => {
      r.assign(0.0);
    });
    return r;
  };

  return {
    find(ray, F, opts, onHit) {
      const Fray = (t: TSLNode): TSLNode => F(ray(t));
      const findAllRoots = opts.backToFront;

      // number of sign changes of F(ray(·)) on (a,b) via Bernstein interpolation
      const nsign = (a: TSLNode, b: TSLNode): TSLNode => {
        const range = b.sub(a);
        const samples: TSLNode[] = [];
        for (let k = 0; k <= N; k++) {
          samples.push(Fray(a.add(range.mul(li[k]))));
        }
        // poly = B * samples  (Bernstein coefficients on [a,b])
        const poly: TSLNode[] = [];
        for (let i = 0; i <= N; i++) {
          let acc: TSLNode | null = null;
          for (let j = 0; j <= N; j++) {
            const c = B[i][j];
            if (c === 0) continue;
            const term = samples[j].mul(c);
            acc = acc === null ? term : acc.add(term);
          }
          poly.push(acc === null ? float(0.0) : acc);
        }
        // count sign changes: |sign(a) - sign(b)| / 2 per consecutive pair
        // (zero coefficient counts as half a change on each side)
        let cnt: TSLNode = float(0.0);
        for (let k = 1; k <= N; k++) {
          cnt = cnt.add(abs(sign(poly[k]).sub(sign(poly[k - 1]))).mul(0.5));
        }
        return cnt;
      };

      // bisection refinement of a bracketed root
      const bisectf = (a: TSLNode, b: TSLNode): TSLNode => {
        const x0 = float(a).toVar();
        const x1 = float(b).toVar();
        const v0 = Fray(x0).toVar();
        const m = x0.add(x1).mul(0.5).toVar();
        for (let i = 0; i < 11; i++) {
          m.assign(x0.add(x1).mul(0.5));
          const vm = Fray(m).toVar();
          If(
            v0.min(vm).lessThanEqual(0.0).and(v0.max(vm).greaterThanEqual(0.0)),
            () => {
              x1.assign(m);
            },
          ).Else(() => {
            x0.assign(m);
            v0.assign(vm);
          });
        }
        return m;
      };

      // --- unit-sphere clip: S(r) = |r|^2 - 1 sampled at t = -2, 0, 2 ---
      const Sval = (t: number): TSLNode => {
        const r = ray(float(t));
        return r.dot(r).sub(1.0);
      };
      const svals = [Sval(-2), Sval(0), Sval(2)];
      const clipCoeff = (row: number): TSLNode => {
        let acc: TSLNode | null = null;
        for (let j = 0; j < 3; j++) {
          const c = B3[row][j];
          if (c === 0) continue;
          const term = svals[j].mul(c);
          acc = acc === null ? term : acc.add(term);
        }
        return acc === null ? float(0.0) : acc;
      };
      const a0 = clipCoeff(0); // constant coefficient
      const a1 = clipCoeff(1); // linear coefficient
      const a2 = clipCoeff(2); // quadratic coefficient
      const D = a1.mul(a1).sub(a2.mul(a0).mul(4.0));

      If(D.greaterThanEqual(0.0), () => {
        const sq = D.sqrt();
        const denom = a2.mul(2.0);
        const l = a1.negate().sub(sq).div(denom).toVar(); // entering
        const u = a1.negate().add(sq).div(denom).toVar(); // leaving

        // --- DFS over the interval [l,u] using heap indices ---
        const id = float(1.0).toVar();
        Loop(maxSteps, () => {
          If(id.greaterThan(0.0), () => {
            const s = gets(id);
            const rangeLU = u.sub(l);
            // back-to-front (translucent) vs front-to-back (opaque) traversal
            const aBack = u.sub(rangeLU.mul(id.add(1.0).div(s).sub(1.0)));
            const bBack = u.sub(rangeLU.mul(id.add(0.0).div(s).sub(1.0)));
            const aFront = l.add(rangeLU.mul(id.add(0.0).div(s).sub(1.0)));
            const bFront = l.add(rangeLU.mul(id.add(1.0).div(s).sub(1.0)));
            const a = select(findAllRoots, aBack, aFront).toVar();
            const b = select(findAllRoots, bBack, bFront).toVar();

            const cnt = nsign(a, b);
            If(cnt.greaterThan(0.5).and(cnt.lessThan(1.5)), () => {
              const t = bisectf(a, b);
              onHit(t, ray(t));
              // translucent: continue DFS; opaque: stop
              id.assign(select(findAllRoots, next(id), float(0.0)));
            })
              .ElseIf(cnt.lessThan(0.5), () => {
                id.assign(next(id));
              })
              .Else(() => {
                id.assign(id.mul(2.0)); // subdivide: visit first child
              });
          });
        });
      });
    },
  };
}
