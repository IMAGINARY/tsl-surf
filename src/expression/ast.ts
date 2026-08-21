/**
 * Abstract syntax tree for trivariate scalar expressions in x, y, z with named
 * scalar parameters. Three node categories, each a superset of the previous:
 *
 * - `ConstNode`: constant in space — numbers and parameters only. Parameters
 *   become uniforms at render time, so these subtrees act as scalar
 *   coefficients.
 * - `PolyNode`: a polynomial in x, y, z with `ConstNode` coefficients. Division
 *   denominators, `^` exponents and function arguments are constant, so a
 *   well-defined total degree always exists. Every `ConstNode` is also a
 *   (degree-0) `PolyNode`.
 * - `GenNode`: a general implicit expression — any `PolyNode`, plus division
 *   by non-constant subtrees, math functions applied to x/y/z, and `^` with a
 *   non-integer or non-literal exponent (TSL `pow`). Has no well-defined
 *   polynomial degree; the renderer approximates it with a configurable
 *   fixed-degree polynomial interpolant along each ray.
 *
 * The parser enforces the constness invariants when building the tree: it
 * always produces the narrowest category the expression fits.
 */

export type Var = 'x' | 'y' | 'z';

export type ConstNode =
  | { kind: 'num'; value: number }
  | { kind: 'param'; name: string }
  | { kind: 'neg'; arg: ConstNode }
  | { kind: 'add'; a: ConstNode; b: ConstNode }
  | { kind: 'sub'; a: ConstNode; b: ConstNode }
  | { kind: 'mul'; a: ConstNode; b: ConstNode }
  | { kind: 'div'; a: ConstNode; b: ConstNode }
  | { kind: 'pow'; base: ConstNode; exp: number } // exp is a non-negative integer
  | { kind: 'func'; name: FuncName; arg: ConstNode };

export type PolyNode =
  | ConstNode
  | { kind: 'var'; name: Var }
  | { kind: 'neg'; arg: PolyNode }
  | { kind: 'add'; a: PolyNode; b: PolyNode }
  | { kind: 'sub'; a: PolyNode; b: PolyNode }
  | { kind: 'mul'; a: PolyNode; b: PolyNode }
  | { kind: 'div'; a: PolyNode; b: ConstNode }
  | { kind: 'pow'; base: PolyNode; exp: number }; // exp is a non-negative integer

/**
 * General implicit expression. Widens the `PolyNode` constructors and adds:
 * - `div` with a non-constant denominator,
 * - `func` applied to a non-constant argument,
 * - `pow` with a non-integer or non-literal exponent (`exp: GenNode`).
 */
export type GenNode =
  | PolyNode
  | { kind: 'neg'; arg: GenNode }
  | { kind: 'add'; a: GenNode; b: GenNode }
  | { kind: 'sub'; a: GenNode; b: GenNode }
  | { kind: 'mul'; a: GenNode; b: GenNode }
  | { kind: 'div'; a: GenNode; b: GenNode }
  | { kind: 'pow'; base: GenNode; exp: number | GenNode }
  | { kind: 'func'; name: FuncName; arg: GenNode };

/** Backwards-compatible alias: any expression node. */
export type Node = GenNode;

/**
 * Result of parsing: discriminated by whether the expression is constant in
 * space (only numbers/parameters), a genuine polynomial in x, y, z, or a
 * general implicit expression (no polynomial degree — approximated at render
 * time with a fixed-degree interpolant).
 */
export type Expression =
  | { type: 'constant'; node: ConstNode }
  | { type: 'polynomial'; node: PolyNode }
  | { type: 'general'; node: GenNode };

/**
 * Unary math functions usable in expressions. In a `PolyNode`/`ConstNode` they
 * may only be applied to subtrees constant in space (contributing degree 0);
 * in a `GenNode` they may also wrap x/y/z (making the expression general).
 *
 * Each entry pairs a CPU implementation (used for constant folding and the test
 * suite) with the name of the matching TSL node method (used by compile-tsl).
 */
export interface FuncDef {
  math: (x: number) => number;
  tsl: string;
}

export const FUNCTIONS = {
  sqrt: { math: Math.sqrt, tsl: 'sqrt' },
  cbrt: { math: Math.cbrt, tsl: 'cbrt' },
  inversesqrt: { math: (x) => 1 / Math.sqrt(x), tsl: 'inverseSqrt' },
  abs: { math: Math.abs, tsl: 'abs' },
  sign: { math: Math.sign, tsl: 'sign' },
  floor: { math: Math.floor, tsl: 'floor' },
  ceil: { math: Math.ceil, tsl: 'ceil' },
  round: { math: Math.round, tsl: 'round' },
  trunc: { math: Math.trunc, tsl: 'trunc' },
  fract: { math: (x) => x - Math.floor(x), tsl: 'fract' },
  saturate: { math: (x) => Math.min(1, Math.max(0, x)), tsl: 'saturate' },
  exp: { math: Math.exp, tsl: 'exp' },
  exp2: { math: (x) => 2 ** x, tsl: 'exp2' },
  log: { math: Math.log, tsl: 'log' },
  log2: { math: Math.log2, tsl: 'log2' },
  sin: { math: Math.sin, tsl: 'sin' },
  cos: { math: Math.cos, tsl: 'cos' },
  tan: { math: Math.tan, tsl: 'tan' },
  asin: { math: Math.asin, tsl: 'asin' },
  acos: { math: Math.acos, tsl: 'acos' },
  atan: { math: Math.atan, tsl: 'atan' },
  sinh: { math: Math.sinh, tsl: 'sinh' },
  cosh: { math: Math.cosh, tsl: 'cosh' },
  tanh: { math: Math.tanh, tsl: 'tanh' },
  asinh: { math: Math.asinh, tsl: 'asinh' },
  acosh: { math: Math.acosh, tsl: 'acosh' },
  atanh: { math: Math.atanh, tsl: 'atanh' },
  radians: { math: (x) => (x * Math.PI) / 180, tsl: 'radians' },
  degrees: { math: (x) => (x * 180) / Math.PI, tsl: 'degrees' },
} satisfies Record<string, FuncDef>;

export type FuncName = keyof typeof FUNCTIONS;

export const isFuncName = (name: string): name is FuncName =>
  Object.prototype.hasOwnProperty.call(FUNCTIONS, name);

export const num = (value: number): ConstNode => ({ kind: 'num', value });
export const param = (name: string): ConstNode => ({ kind: 'param', name });
export const variable = (name: Var): PolyNode => ({ kind: 'var', name });

export function neg(arg: ConstNode): ConstNode;
export function neg(arg: PolyNode): PolyNode;
export function neg(arg: GenNode): GenNode;
export function neg(arg: GenNode): GenNode {
  return { kind: 'neg', arg };
}

export function add(a: ConstNode, b: ConstNode): ConstNode;
export function add(a: PolyNode, b: PolyNode): PolyNode;
export function add(a: GenNode, b: GenNode): GenNode;
export function add(a: GenNode, b: GenNode): GenNode {
  return { kind: 'add', a, b };
}

export function sub(a: ConstNode, b: ConstNode): ConstNode;
export function sub(a: PolyNode, b: PolyNode): PolyNode;
export function sub(a: GenNode, b: GenNode): GenNode;
export function sub(a: GenNode, b: GenNode): GenNode {
  return { kind: 'sub', a, b };
}

export function mul(a: ConstNode, b: ConstNode): ConstNode;
export function mul(a: PolyNode, b: PolyNode): PolyNode;
export function mul(a: GenNode, b: GenNode): GenNode;
export function mul(a: GenNode, b: GenNode): GenNode {
  return { kind: 'mul', a, b };
}

/**
 * Division. Constant denominator → ConstNode/PolyNode; non-constant
 * denominator → GenNode (general expression, no polynomial degree).
 */
export function div(a: ConstNode, b: ConstNode): ConstNode;
export function div(a: PolyNode, b: ConstNode): PolyNode;
export function div(a: GenNode, b: GenNode): GenNode;
export function div(a: GenNode, b: GenNode): GenNode {
  return { kind: 'div', a, b };
}

/**
 * Power. A non-negative integer-literal exponent stays a PolyNode/ConstNode
 * (repeated multiplication, robust for negative bases); any other exponent
 * yields a GenNode compiled to TSL `pow` (undefined for negative bases).
 */
export function pow(base: ConstNode, exp: number): ConstNode;
export function pow(base: PolyNode, exp: number): PolyNode;
export function pow(base: GenNode, exp: number | GenNode): GenNode;
export function pow(base: GenNode, exp: number | GenNode): GenNode {
  return { kind: 'pow', base, exp };
}

/**
 * Function application. Constant argument → ConstNode; non-constant argument
 * → GenNode (general expression).
 */
export function func(name: FuncName, arg: ConstNode): ConstNode;
export function func(name: FuncName, arg: GenNode): GenNode;
export function func(name: FuncName, arg: GenNode): GenNode {
  return { kind: 'func', name, arg };
}

/** Backwards-compatible helper for the common sqrt case. */
export const sqrt = (arg: ConstNode): ConstNode => func('sqrt', arg);

/** Collects the names of all free parameters (identifiers other than x/y/z). */
export function collectParams(node: Node, out: Set<string> = new Set()): Set<string> {
  switch (node.kind) {
    case 'num':
    case 'var':
      break;
    case 'param':
      out.add(node.name);
      break;
    case 'neg':
      collectParams(node.arg, out);
      break;
    case 'pow':
      collectParams(node.base, out);
      if (typeof node.exp !== 'number') collectParams(node.exp, out);
      break;
    case 'func':
      collectParams(node.arg, out);
      break;
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
      collectParams(node.a, out);
      collectParams(node.b, out);
      break;
  }
  return out;
}

/**
 * Narrows a `GenNode` to `ConstNode` if the subtree contains no x/y/z
 * variables (i.e. it is a scalar coefficient). Returns null otherwise.
 */
export function asConst(node: GenNode): ConstNode | null {
  switch (node.kind) {
    case 'num':
    case 'param':
      return node;
    case 'var':
      return null;
    case 'neg': {
      const a = asConst(node.arg);
      return a && neg(a);
    }
    case 'pow': {
      const b = asConst(node.base);
      if (!b || typeof node.exp !== 'number') return null;
      return pow(b, node.exp);
    }
    case 'func': {
      const a = asConst(node.arg);
      return a && func(node.name, a);
    }
    case 'add':
    case 'sub':
    case 'mul':
    case 'div': {
      const a = asConst(node.a);
      if (!a) return null;
      const b = asConst(node.b);
      if (!b) return null;
      switch (node.kind) {
        case 'add':
          return add(a, b);
        case 'sub':
          return sub(a, b);
        case 'mul':
          return mul(a, b);
        case 'div':
          return div(a, b);
      }
    }
  }
}

/**
 * Narrows a `GenNode` to `PolyNode` if the subtree is a genuine polynomial in
 * x, y, z (constant denominators, integer-literal exponents, functions only on
 * constants). Returns null for general expressions.
 */
export function asPoly(node: GenNode): PolyNode | null {
  switch (node.kind) {
    case 'num':
    case 'param':
    case 'var':
      return node;
    case 'neg': {
      const a = asPoly(node.arg);
      return a && neg(a);
    }
    case 'pow': {
      const b = asPoly(node.base);
      if (!b || typeof node.exp !== 'number') return null;
      return pow(b, node.exp);
    }
    case 'func':
      // polynomial functions must have constant arguments
      return asConst(node) as PolyNode | null;
    case 'add':
    case 'sub':
    case 'mul': {
      const a = asPoly(node.a);
      const b = asPoly(node.b);
      if (!a || !b) return null;
      return node.kind === 'add' ? add(a, b) : node.kind === 'sub' ? sub(a, b) : mul(a, b);
    }
    case 'div': {
      const a = asPoly(node.a);
      const b = asConst(node.b);
      if (!a || !b) return null;
      return div(a, b);
    }
  }
}

/** True if the subtree contains no x/y/z variables (i.e. is a scalar coefficient). */
export function isConstantInSpace(node: Node): boolean {
  return asConst(node) !== null;
}
