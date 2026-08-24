import { float } from "three/tsl";
import type { GenNode } from "./ast";
import { FUNCTIONS } from "./ast";

/** Anything TSL treats as a node/number. Kept loose to avoid TSL type friction. */
export type TSLNode = any;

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
      return arg[FUNCTIONS[node.name].tsl]();
    }
  }
}
