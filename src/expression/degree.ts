import type { GenNode, PolyNode } from "./ast";

/**
 * Total polynomial degree in the spatial variables x, y, z, or `null` if the
 * expression is not a polynomial (general `div`/`func`/`pow`).
 * Parameters and numeric constants have degree 0.
 *
 * For a polynomial, this equals the degree of F(ray(pixel, ·)) in the ray
 * parameter t, which drives the number of interpolation nodes used by the
 * intersection algorithm. For a general expression the renderer falls back to
 * a configurable fixed approximation degree.
 */
export function polyDegree(node: GenNode): number | null {
  switch (node.kind) {
    case "num":
    case "param":
      return 0;
    case "var":
      return 1;
    case "ref":
      // A ref's degree is its definition's degree; resolution lands with the
      // parser in step 3. Conservative: unknown here means not a polynomial.
      return null;
    case "neg":
      return polyDegree(node.arg);
    case "add":
    case "sub":
    case "mul":
    case "div": {
      const a = polyDegree(node.a);
      const b = polyDegree(node.b);
      if (a === null || b === null) return null;
      switch (node.kind) {
        case "add":
        case "sub":
          return Math.max(a, b);
        case "mul":
          return a + b;
        case "div":
          // Only a constant (degree-0) denominator keeps the result polynomial.
          return b === 0 ? a : null;
      }
    }
    case "pow": {
      const base = polyDegree(node.base);
      if (base === null) return null;
      if (typeof node.exp === "number") return base * node.exp;
      // General exponent: polynomial only in the trivial cases b^0 or const^e.
      const e = polyDegree(node.exp);
      if (e === null) return null;
      if (e === 0 && base === 0) return 0;
      return null;
    }
    case "func": {
      // Only a constant (degree-0) argument keeps the result polynomial.
      const a = polyDegree(node.arg);
      return a === 0 ? 0 : null;
    }
  }
}

/**
 * Total polynomial degree of a node already known to be a `PolyNode`.
 * Equivalent to `polyDegree` but total (the parser guarantees well-definedness).
 */
export function totalDegree(node: PolyNode): number {
  const d = polyDegree(node);
  if (d === null)
    throw new Error("Internal: PolyNode without polynomial degree.");
  return d;
}
