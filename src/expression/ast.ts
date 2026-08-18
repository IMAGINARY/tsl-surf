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
  | { kind: 'sqrt'; arg: Node }; // arg must be parameter-only / constant

export const num = (value: number): Node => ({ kind: 'num', value });
export const param = (name: string): Node => ({ kind: 'param', name });
export const variable = (name: Var): Node => ({ kind: 'var', name });
export const neg = (arg: Node): Node => ({ kind: 'neg', arg });
export const add = (a: Node, b: Node): Node => ({ kind: 'add', a, b });
export const sub = (a: Node, b: Node): Node => ({ kind: 'sub', a, b });
export const mul = (a: Node, b: Node): Node => ({ kind: 'mul', a, b });
export const div = (a: Node, b: Node): Node => ({ kind: 'div', a, b });
export const pow = (base: Node, exp: number): Node => ({ kind: 'pow', base, exp });
export const sqrt = (arg: Node): Node => ({ kind: 'sqrt', arg });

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
    case 'sqrt':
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
    case 'sqrt':
      return isConstantInSpace(node.arg);
    case 'add':
    case 'sub':
    case 'mul':
    case 'div':
      return isConstantInSpace(node.a) && isConstantInSpace(node.b);
  }
}
