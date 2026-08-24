import { Fn, uv, vec2, vec3, vec4, float } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import type { Matrix3 } from "three";
import { compileToTSL, type TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import { faceForwardNormal } from "./shading/normal";
import { accumulateLighting } from "./shading/lights";
import type { MaterialParams } from "./shading/material-params";
import { buildRootFinderTSL, nodeVec3 } from "./intersection/tsl";

const CAMERA_DIST = 2.2;

export interface SurfaceConfig {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  params: Record<string, TSLNode>;
  zoom: UniformNode<"float", number>;
  mat: UniformNode<"mat3", Matrix3>;
  aspect: UniformNode<"float", number>;
  material: MaterialParams;
  /** Interpolation degree N (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
}

/**
 * Fragment-color node for the implicit-surface ray tracer: pixel → ray,
 * then the intersection finder (sphere clip + Bernstein sign count +
 * bisection DFS) locates roots of F(ray(t)), each shaded and over-composited.
 * Degree-dependent work is unrolled in JS inside the finder; only the DFS is
 * a runtime Loop (see AGENTS.md invariants).
 */
export function buildSurfaceColorNode(cfg: SurfaceConfig): Node<"vec4"> {
  const { ast, gradAst, params, zoom, mat, aspect, material } = cfg;
  const { degree: N, nodes: li, B, B3 } = cfg;

  const finder = buildRootFinderTSL({
    degree: N,
    nodes: li,
    B,
    B3,
    vec3: nodeVec3,
  });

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
    const ray = (t: TSLNode): Node<"vec3"> =>
      mat.mul(
        vec3(pixel.x, pixel.y, 1.0)
          .mul(t.add(CAMERA_DIST))
          .add(vec3(0.0, 0.0, -CAMERA_DIST)),
      );

    // view direction: from hit point toward the camera (ray is affine in t).
    const viewDir = ray(float(0.0))
      .sub(ray(float(1.0)))
      .normalize()
      .toVar();

    const alpha = material.alpha;
    const findAllRoots = alpha.lessThan(0.99);

    // over-composite one shaded intersection into the premultiplied color var
    const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
    const updateColor = (point: Node<"vec3">): void => {
      const normal = faceForwardNormal(evalGrad(point), viewDir);
      const shade = accumulateLighting(material, mat, normal, viewDir);
      const oneMinusA = alpha.oneMinus();
      color.assign(
        vec4(
          color.rgb.mul(oneMinusA).add(shade.mul(alpha)),
          color.a.mul(oneMinusA).add(alpha),
        ),
      );
    };

    finder.find(ray, evalF, { backToFront: findAllRoots }, (_t, point) => {
      updateColor(point);
    });

    // convert premultiplied → straight alpha for standard transparent blending
    const outA = color.a;
    const outRGB = color.rgb.div(outA.max(1e-4));
    return vec4(outRGB, outA);
  });

  return surfaceColor();
}
