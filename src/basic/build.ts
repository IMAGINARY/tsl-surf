import { MeshBasicNodeMaterial, BackSide } from "three/webgpu";
import { parseProgram } from "../expression/parser";
import { collectParams, type GenNode } from "../expression/ast";
import { polyDegree } from "../expression/degree";
import { differentiateProgram } from "../expression/differentiate";
import { ParseError, ErrorCode } from "../expression/errors";
import type { DefinitionTSL } from "../expression/compile-tsl";
import { buildSurfaceColorNode, type SurfaceConfig } from "../surface-node";

/**
 * The analytic result of parsing one surface expression: the AST, its
 * gradient, the sub-expression definitions (user + synthesized derivative
 * defs), the interpolation degree, and the free parameter names.
 */
export interface AnalyzedSurface {
  ast: GenNode;
  gradAst: [GenNode, GenNode, GenNode];
  defs: DefinitionTSL[];
  degree: number;
  params: string[];
}

/**
 * Parse and analyze a single surface source, mirroring the per-row work in
 * `main.ts::rebuild`. Throws `ParseError`/`TokenizeError` on invalid input;
 * `main.ts` and `BasicRenderer` both consume the same shape.
 */
export function analyzeSurface(
  source: string,
  approxDegree = 8,
): AnalyzedSurface {
  const prog = parseProgram(source);
  const expr = prog.expr;
  if (expr.type === "constant")
    throw new ParseError(
      "Expression must contain x, y or z (degree ≥ 1).",
      ErrorCode.NotASurface,
      0,
      source,
      source.length,
    );
  const ast = expr.node;
  const defMap = new Map(prog.defs.map((d) => [d.name, d.expr.node]));
  const resolve = (name: string) => defMap.get(name);
  const degree = polyDegree(ast, resolve) ?? approxDegree;
  const userDefs: DefinitionTSL[] = prog.defs.map((d) => ({
    name: d.name,
    node: d.expr.node,
  }));
  const { grad, derivDefs } = differentiateProgram(userDefs, ast);
  const params = [...collectParams(ast, new Set<string>(), resolve)];
  return {
    ast,
    gradAst: grad,
    defs: [...userDefs, ...derivDefs],
    degree,
    params,
  };
}

/**
 * Wrap the surface color node in the material used by both the app and
 * `BasicRenderer`: fully-lit-in-shader (material-level lighting disabled to
 * avoid double-counting the ambient term), normal transparent blending with
 * the hit depth written for overlays.
 */
export function buildSurfaceMaterial(
  cfg: SurfaceConfig,
): MeshBasicNodeMaterial {
  const surf = buildSurfaceColorNode(cfg);
  const mat = new MeshBasicNodeMaterial();
  mat.colorNode = surf.rgb;
  mat.opacityNode = surf.a;
  mat.lights = false;
  mat.transparent = true;
  mat.depthWrite = true;
  mat.side = BackSide;
  return mat;
}
