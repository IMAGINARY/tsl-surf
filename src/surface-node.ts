import {
  Fn,
  float,
  vec3,
  vec4,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  depth,
  positionLocal,
  modelWorldMatrix,
  modelWorldMatrixInverse,
} from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { compileToTSL, type TSLNode } from "./expression/compile-tsl";
import type { GenNode } from "./expression/ast";
import { faceForwardNormal } from "./shading/normal";
import { accumulateLighting } from "./shading/lights";
import type { MaterialParams } from "./shading/material-params";
import { buildRootFinderTSL } from "./intersection/tsl";

export interface SurfaceConfig {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  params: Record<string, TSLNode>;
  zoom: UniformNode<"float", number>;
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
 * Fragment-color node for the implicit-surface ray tracer. The bounding box
 * is the proxy geometry: per fragment, the live scene camera and the box's
 * inverse world matrix give a ray in **box-local space**, where the
 * expression F and the unit-sphere clip live — transforming the box
 * transforms the surface. The intersection finder (sphere clip + Bernstein
 * sign count + bisection DFS) locates roots of F(ray(t)); each is shaded
 * (normals/world-space view/light directions via the box world matrix) and
 * over-composited. Degree-dependent work is unrolled in JS inside the finder;
 * only the DFS is a runtime Loop (see AGENTS.md invariants).
 */
export function buildSurfaceColorNode(cfg: SurfaceConfig): Node<"vec4"> {
  const { ast, gradAst, params, zoom, material } = cfg;
  const { degree: N, nodes: li, B, B3 } = cfg;

  const finder = buildRootFinderTSL({
    degree: N,
    nodes: li,
    B,
    B3,
  });

  // F(point) = fun(point / zoom); point is in box-local space.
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
    // --- ray in box-local space: camera and box-fragment positions ---
    // cameraPosition is world space; modelWorldMatrixInverse maps it into the
    // box frame. positionLocal is the fragment's box-local coordinate on the
    // box surface. The ray starts at the camera, so the finder's unit-sphere
    // clip (box space) is unchanged regardless of box coverage.
    const camLocal = modelWorldMatrixInverse
      .mul(vec4(cameraPosition, 1.0))
      .xyz.toVar();
    const dirLocal = positionLocal.sub(camLocal).normalize().toVar();

    // ray(t) = camLocal + t * dirLocal (affine in t, as the finder expects)
    const ray = (t: TSLNode): Node<"vec3"> => camLocal.add(dirLocal.mul(t));

    // Shading happens in world space: directions map through
    // mat3(modelWorldMatrix) (rigid box transforms keep directions
    // orthonormal after normalize()).
    const localToWorldDir = modelWorldMatrix.toMat3();
    const viewDir = localToWorldDir.mul(dirLocal.negate()).normalize().toVar();

    const alpha = material.alpha;
    const findAllRoots = alpha.lessThan(0.99);

    // over-composite one shaded intersection into the premultiplied color var
    const color = vec4(0.0, 0.0, 0.0, 0.0).toVar();
    // fragment depth of the nearest hit so far (1.0 = far plane / no hit);
    // written to the built-in depth output so scene depth (wireframes etc.)
    // occludes the surface at the hit point, not at the box face
    const hitDepth = float(1.0).toVar();
    const updateColor = (point: Node<"vec3">): void => {
      const worldGrad = localToWorldDir.mul(evalGrad(point)).normalize();
      const normal = faceForwardNormal(worldGrad, viewDir);
      const shade = accumulateLighting(material, normal, viewDir);
      const oneMinusA = alpha.oneMinus();
      color.assign(
        vec4(
          color.rgb.mul(oneMinusA).add(shade.mul(alpha)),
          color.a.mul(oneMinusA).add(alpha),
        ),
      );
      // clip-space depth of this hit: P · V · M · point
      const clipPos = cameraProjectionMatrix
        .mul(cameraViewMatrix)
        .mul(modelWorldMatrix)
        .mul(vec4(point, 1.0));
      hitDepth.assign(hitDepth.min(clipPos.z.div(clipPos.w)));
    };

    finder.find(ray, evalF, { backToFront: findAllRoots }, (_t, point) => {
      updateColor(point);
    });

    // overwrites the default positionView-based depth (setupDepth runs before
    // the color node, so this later assignment wins); toStack required: bare
    // assigns at Fn top level are not emitted
    depth.assign(hitDepth).toStack();

    // convert premultiplied → straight alpha for standard transparent blending
    const outA = color.a;
    const outRGB = color.rgb.div(outA.max(1e-4));
    return vec4(outRGB, outA);
  });

  return surfaceColor();
}
