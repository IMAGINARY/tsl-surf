import type { FuncName, GenNode, Var } from "./ast";
import * as A from "./ast";

// --- lightweight simplifying constructors (constant folding, 0/1 elimination) ---

const isNum = (n: GenNode, v: number): boolean =>
  n.kind === "num" && n.value === v;

function sAdd(a: GenNode, b: GenNode): GenNode {
  if (isNum(a, 0)) return b;
  if (isNum(b, 0)) return a;
  if (a.kind === "num" && b.kind === "num") return A.num(a.value + b.value);
  return A.add(a, b);
}

function sSub(a: GenNode, b: GenNode): GenNode {
  if (isNum(b, 0)) return a;
  if (isNum(a, 0)) return sNeg(b);
  if (a.kind === "num" && b.kind === "num") return A.num(a.value - b.value);
  return A.sub(a, b);
}

function sNeg(a: GenNode): GenNode {
  if (isNum(a, 0)) return A.num(0);
  if (a.kind === "num") return A.num(-a.value);
  if (a.kind === "neg") return a.arg;
  return A.neg(a);
}

function sMul(a: GenNode, b: GenNode): GenNode {
  if (isNum(a, 0) || isNum(b, 0)) return A.num(0);
  if (isNum(a, 1)) return b;
  if (isNum(b, 1)) return a;
  if (a.kind === "num" && b.kind === "num") return A.num(a.value * b.value);
  return A.mul(a, b);
}

function sDiv(a: GenNode, b: GenNode): GenNode {
  if (isNum(a, 0)) return A.num(0);
  if (isNum(b, 1)) return a;
  if (a.kind === "num" && b.kind === "num") return A.num(a.value / b.value);
  return A.div(a, b);
}

function sPow(base: GenNode, exp: number): GenNode {
  if (exp === 0) return A.num(1);
  if (exp === 1) return base;
  if (base.kind === "num") return A.num(base.value ** exp);
  return A.pow(base, exp);
}

/** General power: integer-literal exponents fold, everything else stays a node. */
function sPowGen(base: GenNode, exp: number | GenNode): GenNode {
  if (typeof exp === "number") return sPow(base, exp);
  if (exp.kind === "num" && Number.isInteger(exp.value) && exp.value >= 0)
    return sPow(base, exp.value);
  return A.pow(base, exp);
}

function sFunc(name: FuncName, arg: GenNode): GenNode {
  if (arg.kind === "num") return A.num(A.FUNCTIONS[name].math(arg.value));
  return A.func(name, arg);
}

/**
 * Derivatives f'(g) of the unary math functions, expressed with the same node
 * constructors (used for the chain rule on general expressions). Piecewise
 * functions (floor, abs, …) use their almost-everywhere derivative.
 */
const FUNCDERIV: Record<FuncName, (g: GenNode) => GenNode> = {
  sqrt: (g) => sDiv(A.num(0.5), sFunc("sqrt", g)),
  cbrt: (g) => sDiv(A.num(1 / 3), sPow(sFunc("cbrt", g), 2)),
  inversesqrt: (g) => sMul(A.num(-0.5), sPowGen(g, A.num(-1.5))),
  abs: (g) => sFunc("sign", g),
  sign: () => A.num(0),
  floor: () => A.num(0),
  ceil: () => A.num(0),
  round: () => A.num(0),
  trunc: () => A.num(0),
  fract: () => A.num(1),
  saturate: () => A.num(0), // a.e.; wrong on the 0..1 ramp, acceptable for normals
  exp: (g) => sFunc("exp", g),
  exp2: (g) => sMul(A.num(Math.LN2), sFunc("exp2", g)),
  log: (g) => sDiv(A.num(1), g),
  log2: (g) => sDiv(A.num(1), sMul(g, A.num(Math.LN2))),
  sin: (g) => sFunc("cos", g),
  cos: (g) => sNeg(sFunc("sin", g)),
  tan: (g) => sDiv(A.num(1), sPow(sFunc("cos", g), 2)),
  asin: (g) => sDiv(A.num(1), sFunc("sqrt", sSub(A.num(1), sPow(g, 2)))),
  acos: (g) => sDiv(A.num(-1), sFunc("sqrt", sSub(A.num(1), sPow(g, 2)))),
  atan: (g) => sDiv(A.num(1), sAdd(A.num(1), sPow(g, 2))),
  sinh: (g) => sFunc("cosh", g),
  cosh: (g) => sFunc("sinh", g),
  tanh: (g) => sSub(A.num(1), sPow(sFunc("tanh", g), 2)),
  asinh: (g) => sDiv(A.num(1), sFunc("sqrt", sAdd(sPow(g, 2), A.num(1)))),
  acosh: (g) => sDiv(A.num(1), sFunc("sqrt", sSub(sPow(g, 2), A.num(1)))),
  atanh: (g) => sDiv(A.num(1), sSub(A.num(1), sPow(g, 2))),
  radians: () => A.num(Math.PI / 180),
  degrees: () => A.num(180 / Math.PI),
};

/**
 * Symbolic partial derivative of the expression `node` with respect to spatial
 * variable `v`. Works on general (non-polynomial) expressions; the result is a
 * `GenNode` mirroring the analytic gradient used for the surface normal.
 */
export function differentiate(
  node: GenNode,
  v: Var,
  resolve?: A.Resolve,
): GenNode {
  switch (node.kind) {
    case "num":
    case "param":
      return A.num(0);
    case "var":
      return A.num(node.name === v ? 1 : 0);
    case "ref": {
      // Differentiating a ref needs its definition body; without a resolver a
      // ref reaching here is an internal error. The body may contain refs to
      // earlier defs, which this recursion resolves the same way.
      const body = resolve?.(node.name);
      if (!body)
        throw new Error(
          `Unresolved sub-expression reference '${node.name}' during differentiation.`,
        );
      return differentiate(body, v, resolve);
    }
    case "neg":
      return sNeg(differentiate(node.arg, v, resolve));
    case "add":
      return sAdd(
        differentiate(node.a, v, resolve),
        differentiate(node.b, v, resolve),
      );
    case "sub":
      return sSub(
        differentiate(node.a, v, resolve),
        differentiate(node.b, v, resolve),
      );
    case "mul": {
      // (a*b)' = a'*b + a*b'
      const da = differentiate(node.a, v, resolve);
      const db = differentiate(node.b, v, resolve);
      return sAdd(sMul(da, node.b), sMul(node.a, db));
    }
    case "div": {
      // (a/b)' = (a'*b - a*b') / b^2
      const da = differentiate(node.a, v, resolve);
      const db = differentiate(node.b, v, resolve);
      return sDiv(sSub(sMul(da, node.b), sMul(node.a, db)), sPow(node.b, 2));
    }
    case "pow": {
      const dbase = differentiate(node.base, v, resolve);
      if (typeof node.exp === "number") {
        // (base^n)' = n * base^(n-1) * base'
        return sMul(
          sMul(A.num(node.exp), sPow(node.base, node.exp - 1)),
          dbase,
        );
      }
      // (b^e)' = b^e * (e'*log(b) + e*b'/b)   — general TSL pow, b > 0
      const dexp = differentiate(node.exp, v, resolve);
      return sMul(
        sPowGen(node.base, node.exp),
        sAdd(
          sMul(dexp, sFunc("log", node.base)),
          sMul(node.exp, sDiv(dbase, node.base)),
        ),
      );
    }
    case "func": {
      // chain rule: f(g)' = f'(g) * g'
      const darg = differentiate(node.arg, v, resolve);
      return sMul(FUNCDERIV[node.name](node.arg), darg);
    }
  }
}

/** Gradient ∇f = (∂f/∂x, ∂f/∂y, ∂f/∂z). */
export function gradient(
  node: GenNode,
  resolve?: A.Resolve,
): [GenNode, GenNode, GenNode] {
  return [
    differentiate(node, "x", resolve),
    differentiate(node, "y", resolve),
    differentiate(node, "z", resolve),
  ];
}
