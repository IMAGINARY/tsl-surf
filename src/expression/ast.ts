/**
 * Abstract syntax tree for trivariate polynomials in x, y, z with named
 * scalar parameters. Only polynomial-producing operators are represented so
 * that a well-defined total degree exists (division is restricted to constant
 * denominators by the parser).
 */

export type Var = 'x' | 'y' | 'z';

export type Node =
  | { kind: 'num'; value: number }
  | { kind: 'param'; name: string }
  | { kind: 'var'; name: Var }
  | { kind: 'neg'; arg: Node }
  | { kind: 'add'; a: Node; b: Node }
  | { kind: 'sub'; a: Node; b: Node }
  | { kind: 'mul'; a: Node; b: Node }
  | { kind: 'div'; a: Node; b: Node } // b must be parameter-only / constant
  | { kind: 'pow'; base: Node; exp: number } // exp is a non-negative integer
  | { kind: 'func'; name: FuncName; arg: Node }; // arg must be parameter-only / constant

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

export const num = (value: number): Node => ({ kind: 'num', value });
export const param = (name: string): Node => ({ kind: 'param', name });
export const variable = (name: Var): Node => ({ kind: 'var', name });
export const neg = (arg: Node): Node => ({ kind: 'neg', arg });
export const add = (a: Node, b: Node): Node => ({ kind: 'add', a, b });
export const sub = (a: Node, b: Node): Node => ({ kind: 'sub', a, b });
export const mul = (a: Node, b: Node): Node => ({ kind: 'mul', a, b });
export const div = (a: Node, b: Node): Node => ({ kind: 'div', a, b });
export const pow = (base: Node, exp: number): Node => ({ kind: 'pow', base, exp });
export const func = (name: FuncName, arg: Node): Node => ({ kind: 'func', name, arg });
/** Backwards-compatible helper for the common sqrt case. */
export const sqrt = (arg: Node): Node => func('sqrt', arg);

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

/** True if the subtree contains no x/y/z variables (i.e. is a scalar coefficient). */
export function isConstantInSpace(node: Node): boolean {
  switch (node.kind) {
    case 'num':
    case 'param':
      return true;
    case 'var':
      return false;
    case 'neg':
      return isConstantInSpace(node.arg);
    case 'pow':
      return isConstantInSpace(node.base);
    case 'func':
      return isConstantInSpace(node.arg);
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
      return isConstantInSpace(node.a) && isConstantInSpace(node.b);
  }
}
