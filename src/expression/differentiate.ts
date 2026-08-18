import type { Node, Var } from './ast';
import * as A from './ast';

// --- lightweight simplifying constructors (constant folding, 0/1 elimination) ---

const isNum = (n: Node, v: number): boolean => n.kind === 'num' && n.value === v;

function sAdd(a: Node, b: Node): Node {
  if (isNum(a, 0)) return b;
  if (isNum(b, 0)) return a;
  if (a.kind === 'num' && b.kind === 'num') return A.num(a.value + b.value);
  return A.add(a, b);
}

function sSub(a: Node, b: Node): Node {
  if (isNum(b, 0)) return a;
  if (isNum(a, 0)) return sNeg(b);
  if (a.kind === 'num' && b.kind === 'num') return A.num(a.value - b.value);
  return A.sub(a, b);
}

function sNeg(a: Node): Node {
  if (isNum(a, 0)) return A.num(0);
  if (a.kind === 'num') return A.num(-a.value);
  if (a.kind === 'neg') return a.arg;
  return A.neg(a);
}

function sMul(a: Node, b: Node): Node {
  if (isNum(a, 0) || isNum(b, 0)) return A.num(0);
  if (isNum(a, 1)) return b;
  if (isNum(b, 1)) return a;
  if (a.kind === 'num' && b.kind === 'num') return A.num(a.value * b.value);
  return A.mul(a, b);
}

function sDiv(a: Node, b: Node): Node {
  if (isNum(a, 0)) return A.num(0);
  if (isNum(b, 1)) return a;
  return A.div(a, b);
}

function sPow(base: Node, exp: number): Node {
  if (exp === 0) return A.num(1);
  if (exp === 1) return base;
  if (base.kind === 'num') return A.num(base.value ** exp);
  return A.pow(base, exp);
}

/**
 * Symbolic partial derivative of the polynomial `node` with respect to spatial
 * variable `v`. Mirrors the analytic gradient (dxF, dyF, dzF) used by the
 * reference renderer for the surface normal.
 */
export function differentiate(node: Node, v: Var): Node {
  switch (node.kind) {
    case 'num':
    case 'param':
      return A.num(0);
    case 'var':
      return A.num(node.name === v ? 1 : 0);
    case 'neg':
      return sNeg(differentiate(node.arg, v));
    case 'add':
      return sAdd(differentiate(node.a, v), differentiate(node.b, v));
    case 'sub':
      return sSub(differentiate(node.a, v), differentiate(node.b, v));
    case 'mul': {
      // (a*b)' = a'*b + a*b'
      const da = differentiate(node.a, v);
      const db = differentiate(node.b, v);
      return sAdd(sMul(da, node.b), sMul(node.a, db));
    }
    case 'div': {
      // denominator is free of x/y/z, so (a/b)' = a'/b
      return sDiv(differentiate(node.a, v), node.b);
    }
    case 'pow': {
      // (base^n)' = n * base^(n-1) * base'
      const dbase = differentiate(node.base, v);
      return sMul(sMul(A.num(node.exp), sPow(node.base, node.exp - 1)), dbase);
    }
    case 'func':
      // arg is free of x/y/z, so the derivative w.r.t. x/y/z is 0.
      return A.num(0);
  }
}

/** Gradient ∇f = (∂f/∂x, ∂f/∂y, ∂f/∂z). */
export function gradient(node: Node): [Node, Node, Node] {
  return [
    differentiate(node, 'x'),
    differentiate(node, 'y'),
    differentiate(node, 'z'),
  ];
}
