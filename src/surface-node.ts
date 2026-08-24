import {
  Fn,
  vec2,
  vec3,
  vec4,
  float,
  uv,
  add,
  Loop,
  If,
  select,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { Matrix3 } from "three";
import { compileToTSL, type TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import { faceForwardNormal } from "./shading/normal";
import { accumulateLighting } from "./shading/lights";
import type { MaterialParams } from "./shading/material-params";

const CAMERA_DIST = 2.2; // fixed camera distance, as in the reference ray()

export interface SurfaceConfig {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  /** Parameter name → TSL uniform node. */
  params: Record<string, TSLNode>;
  zoom: TSLNode; // float uniform
  mat: UniformNode<"mat3", Matrix3>; // camera rotation
  aspect: TSLNode; // float uniform (width / height)
  material: MaterialParams;
  degree: number; // N
  nodes: number[]; // interpolation nodes li, length N+1
  B: number[][]; // Bernstein interpolation matrix, (N+1)×(N+1)
  B3: number[][]; // quadratic clip matrix, 3×3
}

/**
 * Builds the fragment color node implementing the ray/surface intersection
 * algorithm in TSL:
 *
 *   1. Camera ray per pixel (rotated by `mat`).
 *   2. Unit-sphere clip via quadratic interpolation (t = -2, 0, 2) + discriminant
 *      → entry/exit parameters [l, u].
 *   3. Binary-tree DFS over sub-intervals (heap indices). Per interval: sample F
 *      along the ray at the interpolation nodes, map to the Bernstein basis (B),
 *      count sign changes (Descartes). 1 → root (bisection refine → shade);
 *      0 → skip; ≥2 → subdivide.
 *   4. Shading via composable Three.js BSDF modules; premultiplied-alpha blend.
 *
 * The degree N is a build-time constant, so all N-dependent work is unrolled in
 * JavaScript into straight-line TSL; only the DFS is a runtime Loop. For
 * general (non-polynomial) expressions, N is the fixed approximation degree:
 * the Bernstein sign count then classifies the degree-N interpolant of f
 * through the nodes, an approximation whose accuracy grows with N — bisection
 * still refines on the true f.
 *
 * Returns a vec4 node with straight (non-premultiplied) alpha.
 */
export function buildSurfaceColorNode(cfg: SurfaceConfig): Node<"vec4"> {
  const { ast, gradAst, params, zoom, mat, aspect, material } = cfg;
  const { degree: N, nodes: li, B, B3 } = cfg;
  const maxSteps = Math.min(N * 8, 80);

  // F(point) = fun(point / zoom); point is in ray space.
  const evalF = (point: Node<"vec3">): TSLNode => {
    const ctx = {
      x: point.x.div(zoom),
      y: point.y.div(zoom),
      z: point.z.div(zoom),
      params,
    };
    return compileToTSL(ast, ctx);
  };

  const evalGrad = (point: Node<"vec3">): Node<"vec3"> => {
    const ctx = {
      x: point.x.div(zoom),
      y: point.y.div(zoom),
      z: point.z.div(zoom),
      params,
    };
    return vec3(
      compileToTSL(gradAst[0], ctx),
      compileToTSL(gradAst[1], ctx),
      compileToTSL(gradAst[2], ctx),
    );
  };

  const surfaceColor = Fn(() => {
    // --- pixel coordinate in [-1,1], aspect-corrected on the long axis ---
    const st = uv().sub(0.5).mul(2.0);
    const pixel = vec2(
      st.x.mul(aspect.max(1.0)),
      st.y.mul(float(1.0).div(aspect).max(1.0)),
    ).toVar();

    // ray(pixel, t) = mat * ((t + d) * (pixel.x, pixel.y, 1) + (0, 0, -d))
    const ray = (t: TSLNode | number): Node<"vec3"> =>
      mat.mul(
        vec3(pixel.x, pixel.y, 1.0)
          .mul(add(t, CAMERA_DIST))
          .add(vec3(0.0, 0.0, -CAMERA_DIST)),
      );

    const Fray = (t: TSLNode): TSLNode => evalF(ray(t));

    // view direction: from hit point toward the camera (ray is affine in t).
    const viewDir = ray(0.0).sub(ray(1.0)).normalize().toVar();

    const alpha = material.alpha;
    const findAllRoots = alpha.lessThan(0.99);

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
      // count sign changes (bracketing zero between consecutive coefficients)
      const cnt = float(0.0).toVar();
      for (let k = 1; k <= N; k++) {
        const lo = poly[k - 1].min(poly[k]);
        const hi = poly[k - 1].max(poly[k]);
        If(lo.lessThanEqual(0.0).and(hi.greaterThanEqual(0.0)), () => {
          cnt.addAssign(1.0);
        });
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

    // over-composite one shaded intersection into the premultiplied color var
    const updateColor = (color: Node<"vec4">, dst: TSLNode): void => {
      const hit = ray(dst);
      const normal = faceForwardNormal(evalGrad(hit), viewDir);
      const shade = accumulateLighting(material, mat, normal, viewDir);
      const oneMinusA = alpha.oneMinus();
      color.assign(
        vec4(
          color.rgb.mul(oneMinusA).add(shade.mul(alpha)),
          color.a.mul(oneMinusA).add(alpha),
        ),
      );
    };

    // --- unit-sphere clip: S(r) = |r|^2 - 1 sampled at t = -2, 0, 2 ---
    const Sval = (t: number): TSLNode => {
      const r = ray(t);
      return r.dot(r).sub(1.0);
    };
    const s0 = Sval(-2);
    const s1 = Sval(0);
    const s2 = Sval(2);
    const svals = [s0, s1, s2];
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

    const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();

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
            updateColor(color, bisectf(a, b));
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

    // convert premultiplied → straight alpha for standard transparent blending
    const outA = color.a;
    const outRGB = color.rgb.div(outA.max(1e-4));
    return vec4(outRGB, outA);
  });

  return surfaceColor();
}
