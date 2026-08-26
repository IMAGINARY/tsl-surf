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
 * How to differentiate a `ref`: given its name and the target variable,
 * return the derivative expression to substitute for it. The default
 * (`differentiate` with an `A.Resolve`) inlines the definition body and
 * differentiates it recursively; `differentiateProgram` instead returns a
 * memoized `ref` to a synthesized per-def derivative definition.
 */
type RefDifferentiator = (name: string, v: Var) => GenNode;

/**
 * Symbolic partial derivative of the expression `node` with respect to spatial
 * variable `v`. Works on general (non-polynomial) expressions; the result is a
 * `GenNode` mirroring the analytic gradient used for the surface normal.
 *
 * `resolve` is an `A.Resolve` mapping a ref name to its definition body; the
 * body is differentiated inline (recursively). For memoized per-def
 * derivatives use `differentiateProgram`.
 */
export function differentiate(
  node: GenNode,
  v: Var,
  resolve?: A.Resolve,
): GenNode {
  // Default ref handling: inline the resolved body and differentiate it.
  const diffRef: RefDifferentiator = (name, var_) => {
    const body = resolve?.(name);
    if (!body)
      throw new Error(
        `Unresolved sub-expression reference '${name}' during differentiation.`,
      );
    return differentiate(body, var_, resolve);
  };
  return differentiateWith(node, v, diffRef);
}

/** Worker: differentiate, with ref substitution governed by `diffRef`. */
function differentiateWith(
  node: GenNode,
  v: Var,
  diffRef: RefDifferentiator,
): GenNode {
  const rec = (n: GenNode): GenNode => differentiateWith(n, v, diffRef);
  switch (node.kind) {
    case "num":
    case "param":
      return A.num(0);
    case "var":
      return A.num(node.name === v ? 1 : 0);
    case "ref":
      return diffRef(node.name, v);
    case "neg":
      return sNeg(rec(node.arg));
    case "add":
      return sAdd(rec(node.a), rec(node.b));
    case "sub":
      return sSub(rec(node.a), rec(node.b));
    case "mul": {
      // (a*b)' = a'*b + a*b'
      const da = rec(node.a);
      const db = rec(node.b);
      return sAdd(sMul(da, node.b), sMul(node.a, db));
    }
    case "div": {
      // (a/b)' = (a'*b - a*b') / b^2
      const da = rec(node.a);
      const db = rec(node.b);
      return sDiv(sSub(sMul(da, node.b), sMul(node.a, db)), sPow(node.b, 2));
    }
    case "pow": {
      const dbase = rec(node.base);
      if (typeof node.exp === "number") {
        // (base^n)' = n * base^(n-1) * base'
        return sMul(
          sMul(A.num(node.exp), sPow(node.base, node.exp - 1)),
          dbase,
        );
      }
      // (b^e)' = b^e * (e'*log(b) + e*b'/b)   — general TSL pow, b > 0
      const dexp = rec(node.exp);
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
      const darg = rec(node.arg);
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

/**
 * Synthesized derivative-definition name for `name` differentiated by `v`.
 * The `$` separator cannot appear in user identifiers (the tokenizer rejects
 * it as `UnexpectedChar`), so these names never collide with user defs.
 */
const derivName = (name: string, v: Var): string => `${name}$d${v}`;

/** A named sub-expression definition (`name = node`). */
export interface Def {
  name: string;
  node: GenNode;
}

/**
 * Differentiate a whole program (`defs` in source order, then `main`),
 * memoizing each def's derivative per spatial variable. This is reverse-mode
 * (backprop) applied statically to the def graph: each def's derivative is
 * built exactly once per variable, and a `ref name` differentiates to
 * `ref name$d{v}` — a memoized lookup, not an inlined body.
 *
 * Without this, differentiating `ref`s inline (the default `resolve` path)
 * re-emits the derivative of each def body at every ref occurrence, which
 * grows exponentially along def chains (`a=x+y; b=a*a; c=b*b; c`). Here the
 * synthesized derivative defs become shared `.toVar()`s at TSL compile time,
 * so the shader emits each def's derivative exactly once.
 *
 * Returns the gradient of `main` (whose refs resolve to the synthesized
 * derivative defs) plus the synthesized derivative defs themselves, in
 * source order interleaved so each follows the defs it references. Append
 * `derivDefs` after the program's user defs when compiling.
 */
export function differentiateProgram(
  defs: readonly Def[],
  main: GenNode,
): { grad: [GenNode, GenNode, GenNode]; derivDefs: Def[] } {
  const derivDefs: Def[] = [];
  const memo = new Map<string, GenNode>(); // `${name}$d${v}` -> its body

  const isZero = (n: GenNode): boolean => n.kind === "num" && n.value === 0;

  /** Derivative of `ref name` w.r.t. `v`: memoized, shared via a synthesized def. */
  const diffRef: RefDifferentiator = (name, v) => {
    const dn = derivName(name, v);
    if (!memo.has(dn)) {
      const def = defs.find((d) => d.name === name);
      if (!def)
        throw new Error(
          `Unresolved sub-expression reference '${name}' during differentiation.`,
        );
      const body = differentiateWith(def.node, v, diffRef);
      memo.set(dn, body);
      // Only non-constant derivatives become synthesized defs (shared vars at
      // compile time). A constant derivative is the literal 0 and must NOT
      // become a `ref`: a constant def body reaches compileToTSL's ref case
      // (which reads ctx.defs) because asConst/asPoly preserve refs, and no
      // defs entry exists for it during evalF. Returning `num(0)` sidesteps
      // that and lets the simplifiers fold the zero away.
      if (!isZero(body)) derivDefs.push({ name: dn, node: body });
    }
    const body = memo.get(dn)!;
    return isZero(body) ? body : A.ref(dn);
  };

  const grad: [GenNode, GenNode, GenNode] = [
    differentiateWith(main, "x", diffRef),
    differentiateWith(main, "y", diffRef),
    differentiateWith(main, "z", diffRef),
  ];
  // derivDefs were pushed in dependency order (each after the defs it refs).
  return { grad, derivDefs };
}
