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
 *
 * Nodes are generic over a userdata slot `data`, supplied as a type parameter:
 * the parser emits `GenNode<SpanData>` (source offsets for error reporting),
 * while the differentiator and constant folder synthesize `GenNode<unknown>`
 * nodes with no data attached.
 */

export type Var = "x" | "y" | "z";

/** Half-open character range `[start, end)` into the original input string. */
export interface Span {
  start: number;
  end: number;
}

/** Userdata slot present on every node; absent unless a constructor sets it. */
interface Slot<T> {
  data?: T;
}

export type ConstNode<T = unknown> =
  | ({ kind: "num"; value: number } & Slot<T>)
  | ({ kind: "param"; name: string } & Slot<T>)
  | ({ kind: "neg"; arg: ConstNode<T> } & Slot<T>)
  | ({ kind: "add"; a: ConstNode<T>; b: ConstNode<T> } & Slot<T>)
  | ({ kind: "sub"; a: ConstNode<T>; b: ConstNode<T> } & Slot<T>)
  | ({ kind: "mul"; a: ConstNode<T>; b: ConstNode<T> } & Slot<T>)
  | ({ kind: "div"; a: ConstNode<T>; b: ConstNode<T> } & Slot<T>)
  | ({ kind: "pow"; base: ConstNode<T>; exp: number } & Slot<T>) // exp is a non-negative integer
  | ({ kind: "func"; name: FuncName; arg: ConstNode<T> } & Slot<T>);

export type PolyNode<T = unknown> =
  | ConstNode<T>
  | ({ kind: "var"; name: Var } & Slot<T>)
  | ({ kind: "neg"; arg: PolyNode<T> } & Slot<T>)
  | ({ kind: "add"; a: PolyNode<T>; b: PolyNode<T> } & Slot<T>)
  | ({ kind: "sub"; a: PolyNode<T>; b: PolyNode<T> } & Slot<T>)
  | ({ kind: "mul"; a: PolyNode<T>; b: PolyNode<T> } & Slot<T>)
  | ({ kind: "div"; a: PolyNode<T>; b: ConstNode<T> } & Slot<T>)
  | ({ kind: "pow"; base: PolyNode<T>; exp: number } & Slot<T>); // exp is a non-negative integer

/**
 * General implicit expression. Widens the `PolyNode` constructors and adds:
 * - `div` with a non-constant denominator,
 * - `func` applied to a non-constant argument,
 * - `pow` with a non-integer or non-literal exponent (`exp: GenNode`).
 */
export type GenNode<T = unknown> =
  | PolyNode<T>
  | ({ kind: "neg"; arg: GenNode<T> } & Slot<T>)
  | ({ kind: "add"; a: GenNode<T>; b: GenNode<T> } & Slot<T>)
  | ({ kind: "sub"; a: GenNode<T>; b: GenNode<T> } & Slot<T>)
  | ({ kind: "mul"; a: GenNode<T>; b: GenNode<T> } & Slot<T>)
  | ({ kind: "div"; a: GenNode<T>; b: GenNode<T> } & Slot<T>)
  | ({ kind: "pow"; base: GenNode<T>; exp: number | GenNode<T> } & Slot<T>)
  | ({ kind: "func"; name: FuncName; arg: GenNode<T> } & Slot<T>);

/** Backwards-compatible alias: any expression node. */
export type Node<T = unknown> = GenNode<T>;

/**
 * Result of parsing: discriminated by whether the expression is constant in
 * space (only numbers/parameters), a genuine polynomial in x, y, z, or a
 * general implicit expression (no polynomial degree — approximated at render
 * time with a fixed-degree interpolant).
 */
export type Expression<T = unknown> =
  | { type: "constant"; node: ConstNode<T> }
  | { type: "polynomial"; node: PolyNode<T> }
  | { type: "general"; node: GenNode<T> };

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
  sqrt: { math: Math.sqrt, tsl: "sqrt" },
  cbrt: { math: Math.cbrt, tsl: "cbrt" },
  inversesqrt: { math: (x) => 1 / Math.sqrt(x), tsl: "inverseSqrt" },
  abs: { math: Math.abs, tsl: "abs" },
  sign: { math: Math.sign, tsl: "sign" },
  floor: { math: Math.floor, tsl: "floor" },
  ceil: { math: Math.ceil, tsl: "ceil" },
  round: { math: Math.round, tsl: "round" },
  trunc: { math: Math.trunc, tsl: "trunc" },
  fract: { math: (x) => x - Math.floor(x), tsl: "fract" },
  saturate: { math: (x) => Math.min(1, Math.max(0, x)), tsl: "saturate" },
  exp: { math: Math.exp, tsl: "exp" },
  exp2: { math: (x) => 2 ** x, tsl: "exp2" },
  log: { math: Math.log, tsl: "log" },
  log2: { math: Math.log2, tsl: "log2" },
  sin: { math: Math.sin, tsl: "sin" },
  cos: { math: Math.cos, tsl: "cos" },
  tan: { math: Math.tan, tsl: "tan" },
  asin: { math: Math.asin, tsl: "asin" },
  acos: { math: Math.acos, tsl: "acos" },
  atan: { math: Math.atan, tsl: "atan" },
  sinh: { math: Math.sinh, tsl: "sinh" },
  cosh: { math: Math.cosh, tsl: "cosh" },
  tanh: { math: Math.tanh, tsl: "tanh" },
  asinh: { math: Math.asinh, tsl: "asinh" },
  acosh: { math: Math.acosh, tsl: "acosh" },
  atanh: { math: Math.atanh, tsl: "atanh" },
  radians: { math: (x) => (x * Math.PI) / 180, tsl: "radians" },
  degrees: { math: (x) => (x * 180) / Math.PI, tsl: "degrees" },
} satisfies Record<string, FuncDef>;

export type FuncName = keyof typeof FUNCTIONS;

export const isFuncName = (name: string): name is FuncName =>
  Object.prototype.hasOwnProperty.call(FUNCTIONS, name);

const withData = <N extends object, T>(node: N, data: T | undefined): N =>
  data === undefined ? node : { ...node, data };

export const num = <T = unknown>(value: number, data?: T): ConstNode<T> =>
  withData({ kind: "num", value }, data);
export const param = <T = unknown>(name: string, data?: T): ConstNode<T> =>
  withData({ kind: "param", name }, data);
export const variable = <T = unknown>(name: Var, data?: T): PolyNode<T> =>
  withData({ kind: "var", name }, data);

export function neg<T>(arg: ConstNode<T>, data?: T): ConstNode<T>;
export function neg<T>(arg: PolyNode<T>, data?: T): PolyNode<T>;
export function neg<T>(arg: GenNode<T>, data?: T): GenNode<T>;
export function neg<T>(arg: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "neg", arg }, data);
}

export function add<T>(
  a: ConstNode<T>,
  b: ConstNode<T>,
  data?: T,
): ConstNode<T>;
export function add<T>(a: PolyNode<T>, b: PolyNode<T>, data?: T): PolyNode<T>;
export function add<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T>;
export function add<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "add", a, b }, data);
}

export function sub<T>(
  a: ConstNode<T>,
  b: ConstNode<T>,
  data?: T,
): ConstNode<T>;
export function sub<T>(a: PolyNode<T>, b: PolyNode<T>, data?: T): PolyNode<T>;
export function sub<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T>;
export function sub<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "sub", a, b }, data);
}

export function mul<T>(
  a: ConstNode<T>,
  b: ConstNode<T>,
  data?: T,
): ConstNode<T>;
export function mul<T>(a: PolyNode<T>, b: PolyNode<T>, data?: T): PolyNode<T>;
export function mul<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T>;
export function mul<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "mul", a, b }, data);
}

/**
 * Division. Constant denominator → ConstNode/PolyNode; non-constant
 * denominator → GenNode (general expression, no polynomial degree).
 */
export function div<T>(
  a: ConstNode<T>,
  b: ConstNode<T>,
  data?: T,
): ConstNode<T>;
export function div<T>(a: PolyNode<T>, b: ConstNode<T>, data?: T): PolyNode<T>;
export function div<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T>;
export function div<T>(a: GenNode<T>, b: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "div", a, b }, data);
}

/**
 * Power. A non-negative integer-literal exponent stays a PolyNode/ConstNode
 * (repeated multiplication, robust for negative bases); any other exponent
 * yields a GenNode compiled to TSL `pow` (undefined for negative bases).
 */
export function pow<T>(base: ConstNode<T>, exp: number, data?: T): ConstNode<T>;
export function pow<T>(base: PolyNode<T>, exp: number, data?: T): PolyNode<T>;
export function pow<T>(
  base: GenNode<T>,
  exp: number | GenNode<T>,
  data?: T,
): GenNode<T>;
export function pow<T>(
  base: GenNode<T>,
  exp: number | GenNode<T>,
  data?: T,
): GenNode<T> {
  return withData({ kind: "pow", base, exp }, data);
}

/**
 * Function application. Constant argument → ConstNode; non-constant argument
 * → GenNode (general expression).
 */
export function func<T>(
  name: FuncName,
  arg: ConstNode<T>,
  data?: T,
): ConstNode<T>;
export function func<T>(name: FuncName, arg: GenNode<T>, data?: T): GenNode<T>;
export function func<T>(name: FuncName, arg: GenNode<T>, data?: T): GenNode<T> {
  return withData({ kind: "func", name, arg }, data);
}

/** Backwards-compatible helper for the common sqrt case. */
export const sqrt = <T = unknown>(arg: ConstNode<T>): ConstNode<T> =>
  func("sqrt", arg);

/** Collects the names of all free parameters (identifiers other than x/y/z). */
export function collectParams<T>(
  node: Node<T>,
  out: Set<string> = new Set(),
): Set<string> {
  switch (node.kind) {
    case "num":
    case "var":
      break;
    case "param":
      out.add(node.name);
      break;
    case "neg":
      collectParams(node.arg, out);
      break;
    case "pow":
      collectParams(node.base, out);
      if (typeof node.exp !== "number") collectParams(node.exp, out);
      break;
    case "func":
      collectParams(node.arg, out);
      break;
    case "add":
    case "sub":
    case "mul":
    case "div":
      collectParams(node.a, out);
      collectParams(node.b, out);
      break;
  }
  return out;
}

/**
 * Narrows a `GenNode` to `ConstNode` if the subtree contains no x/y/z
 * variables (i.e. it is a scalar coefficient). Returns null otherwise.
 * The rebuilt nodes keep the userdata of the node they were narrowed from.
 */
export function asConst<T>(node: GenNode<T>): ConstNode<T> | null {
  switch (node.kind) {
    case "num":
    case "param":
      return node;
    case "var":
      return null;
    case "neg": {
      const a = asConst(node.arg);
      return a && neg(a, node.data);
    }
    case "pow": {
      const b = asConst(node.base);
      if (!b || typeof node.exp !== "number") return null;
      return pow(b, node.exp, node.data);
    }
    case "func": {
      const a = asConst(node.arg);
      return a && func(node.name, a, node.data);
    }
    case "add":
    case "sub":
    case "mul":
    case "div": {
      const a = asConst(node.a);
      if (!a) return null;
      const b = asConst(node.b);
      if (!b) return null;
      switch (node.kind) {
        case "add":
          return add(a, b, node.data);
        case "sub":
          return sub(a, b, node.data);
        case "mul":
          return mul(a, b, node.data);
        case "div":
          return div(a, b, node.data);
      }
    }
  }
}

/**
 * Narrows a `GenNode` to `PolyNode` if the subtree is a genuine polynomial in
 * x, y, z (constant denominators, integer-literal exponents, functions only on
 * constants). Returns null for general expressions.
 * The rebuilt nodes keep the userdata of the node they were narrowed from.
 */
export function asPoly<T>(node: GenNode<T>): PolyNode<T> | null {
  switch (node.kind) {
    case "num":
    case "param":
    case "var":
      return node as PolyNode<T>; // T is phantom on leaves with no userdata set
    case "neg": {
      const a = asPoly(node.arg);
      return a && neg(a, node.data);
    }
    case "pow": {
      const b = asPoly(node.base);
      if (!b || typeof node.exp !== "number") return null;
      return pow(b, node.exp, node.data);
    }
    case "func":
      // polynomial functions must have constant arguments
      return asConst(node) as PolyNode<T> | null;
    case "add":
    case "sub":
    case "mul": {
      const a = asPoly(node.a);
      const b = asPoly(node.b);
      if (!a || !b) return null;
      return node.kind === "add"
        ? add(a, b, node.data)
        : node.kind === "sub"
          ? sub(a, b, node.data)
          : mul(a, b, node.data);
    }
    case "div": {
      const a = asPoly(node.a);
      const b = asConst(node.b);
      if (!a || !b) return null;
      return div(a, b, node.data);
    }
  }
}

/** True if the subtree contains no x/y/z variables (i.e. is a scalar coefficient). */
export function isConstantInSpace<T>(node: Node<T>): boolean {
  return asConst(node) !== null;
}
