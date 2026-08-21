/**
 * Abstract syntax tree for trivariate polynomials in x, y, z with named
 * scalar parameters. Two node categories:
 *
 * - `ConstNode`: constant in space — numbers and parameters only. Parameters
 *   become uniforms at render time, so these subtrees act as scalar
 *   coefficients. Division denominators, `^` bases/exponents (via the parser)
 *   and function arguments must be constant.
 * - `PolyNode`: a polynomial in x, y, z with `ConstNode` coefficients. Every
 *   `ConstNode` is also a (degree-0) `PolyNode`.
 *
 * The parser enforces the constness invariants when building the tree, so a
 * well-defined total degree always exists for `PolyNode`s.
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

/** Backwards-compatible alias: any expression node. */
export type Node = PolyNode;

/**
 * Result of parsing: discriminated by whether the expression is constant in
 * space (only numbers/parameters) or a genuine polynomial in x, y, z.
 */
export type Expression =
  | { type: 'constant'; node: ConstNode }
  | { type: 'polynomial'; node: PolyNode };

/**
 * Unary math functions usable in expressions. Because the surface must stay a
 * polynomial in x, y, z with a well-defined total degree, every such function
 * may only be applied to a subtree that is constant in space (numbers and
 * parameters). Then it contributes degree 0 and its spatial derivative is 0.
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
export function neg(arg: PolyNode): PolyNode {
  return { kind: 'neg', arg };
}

export function add(a: ConstNode, b: ConstNode): ConstNode;
export function add(a: PolyNode, b: PolyNode): PolyNode;
export function add(a: PolyNode, b: PolyNode): PolyNode {
  return { kind: 'add', a, b };
}

export function sub(a: ConstNode, b: ConstNode): ConstNode;
export function sub(a: PolyNode, b: PolyNode): PolyNode;
export function sub(a: PolyNode, b: PolyNode): PolyNode {
  return { kind: 'sub', a, b };
}

export function mul(a: ConstNode, b: ConstNode): ConstNode;
export function mul(a: PolyNode, b: PolyNode): PolyNode;
export function mul(a: PolyNode, b: PolyNode): PolyNode {
  return { kind: 'mul', a, b };
}

/** Division: the denominator must be constant in space (enforced by parser). */
export function div(a: ConstNode, b: ConstNode): ConstNode;
export function div(a: PolyNode, b: ConstNode): PolyNode;
export function div(a: PolyNode, b: ConstNode): PolyNode {
  return { kind: 'div', a, b };
}

export function pow(base: ConstNode, exp: number): ConstNode;
export function pow(base: PolyNode, exp: number): PolyNode;
export function pow(base: PolyNode, exp: number): PolyNode {
  return { kind: 'pow', base, exp };
}

/** Function application: the argument must be constant in space. */
export const func = (name: FuncName, arg: ConstNode): ConstNode => ({
  kind: 'func',
  name,
  arg,
});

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
 * Narrows a `PolyNode` to `ConstNode` if the subtree contains no x/y/z
 * variables (i.e. it is a scalar coefficient). Returns null otherwise.
 */
export function asConst(node: PolyNode): ConstNode | null {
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
      return b && pow(b, node.exp);
    }
    case 'func':
      return node; // func arg is ConstNode by construction
    case 'add':
    case 'sub':
    case 'mul':
    case 'div': {
      const a = asConst(node.a);
      if (!a) return null;
      // div denominators are ConstNode by construction; for the other
      // operators both sides may still be polynomial.
      const b = node.kind === 'div' ? node.b : asConst(node.b);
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

/** True if the subtree contains no x/y/z variables (i.e. is a scalar coefficient). */
export function isConstantInSpace(node: Node): boolean {
  return asConst(node) !== null;
}
