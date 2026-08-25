import { float } from "three/tsl";
import type Node from "three/src/nodes/core/Node.js";
import type { FuncName, GenNode } from "./ast";

/** Scalar TSL expression node. */
export type TSLNode = Node<"float">;

type UnaryMethod = (n: TSLNode) => TSLNode;

/** Typed dispatch table matching `FUNCTIONS[name].tsl` to the TSL method. */
const TSL_FUNCS: Record<FuncName, UnaryMethod> = {
  sqrt: (n) => n.sqrt(),
  cbrt: (n) => n.cbrt(),
  inversesqrt: (n) => n.inverseSqrt(),
  abs: (n) => n.abs(),
  sign: (n) => n.sign(),
  floor: (n) => n.floor(),
  ceil: (n) => n.ceil(),
  round: (n) => n.round(),
  trunc: (n) => n.trunc(),
  fract: (n) => n.fract(),
  saturate: (n) => n.saturate(),
  exp: (n) => n.exp(),
  exp2: (n) => n.exp2(),
  log: (n) => n.log(),
  log2: (n) => n.log2(),
  sin: (n) => n.sin(),
  cos: (n) => n.cos(),
  tan: (n) => n.tan(),
  asin: (n) => n.asin(),
  acos: (n) => n.acos(),
  atan: (n) => n.atan(),
  sinh: (n) => n.sinh(),
  cosh: (n) => n.cosh(),
  tanh: (n) => n.tanh(),
  asinh: (n) => n.asinh(),
  acosh: (n) => n.acosh(),
  atanh: (n) => n.atanh(),
  radians: (n) => n.radians(),
  degrees: (n) => n.degrees(),
};

export interface CompileContext {
  x: TSLNode;
  y: TSLNode;
  z: TSLNode;
  /** Parameter name → TSL node (typically a uniform). */
  params: Record<string, TSLNode>;
}

/** Integer power expanded into repeated multiplication (robust for negative bases). */
function powInt(base: TSLNode, exp: number): TSLNode {
  if (exp === 0) return float(1);
  let result: TSLNode = base;
  for (let i = 1; i < exp; i++) result = result.mul(base);
  return result;
}

/**
 * Compile an expression AST into a TSL expression tree evaluated at the point
 * (ctx.x, ctx.y, ctx.z) with parameters bound from ctx.params. Integer
 * exponents unroll to repeated multiplication; general (non-integer or
 * non-literal) exponents lower to TSL `pow` (undefined for negative bases).
 */
export function compileToTSL(node: GenNode, ctx: CompileContext): TSLNode {
  switch (node.kind) {
    case "num":
      return float(node.value);
    case "param": {
      const p = ctx.params[node.name];
      if (p === undefined)
        throw new Error(
          `Unbound parameter '${node.name}' during TSL compilation.`,
        );
      return p;
    }
    case "var":
      return ctx[node.name];
    case "ref":
      // Refs are resolved before compilation (step 3 wires the parser's
      // definitions in); a ref reaching here is an internal error.
      throw new Error(
        `Unresolved sub-expression reference '${node.name}' during TSL compilation.`,
      );
    case "neg":
      return compileToTSL(node.arg, ctx).negate();
    case "add":
      return compileToTSL(node.a, ctx).add(compileToTSL(node.b, ctx));
    case "sub":
      return compileToTSL(node.a, ctx).sub(compileToTSL(node.b, ctx));
    case "mul":
      return compileToTSL(node.a, ctx).mul(compileToTSL(node.b, ctx));
    case "div":
      return compileToTSL(node.a, ctx).div(compileToTSL(node.b, ctx));
    case "pow": {
      const base = compileToTSL(node.base, ctx);
      return typeof node.exp === "number"
        ? powInt(base, node.exp)
        : base.pow(compileToTSL(node.exp, ctx));
    }
    case "func": {
      const arg = compileToTSL(node.arg, ctx);
      return TSL_FUNCS[node.name](arg);
    }
  }
}
