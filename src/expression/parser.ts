import type { Expression, GenNode, Var } from './ast';
import * as A from './ast';
import { tokenize, type Token } from './tokenizer';

export class ParseError extends Error {}

const VARS: ReadonlySet<string> = new Set(['x', 'y', 'z']);

/**
 * Recursive-descent parser producing an expression AST.
 *
 * Grammar (precedence low → high):
 *   expr   := term (('+' | '-') term)*
 *   term   := factor (('*' | '/') factor | factor)*   // juxtaposition = multiply
 *   factor := '-' factor | power
 *   power  := atom ('^' factor)?
 *   atom   := number | ident | '(' expr ')'
 *
 * Identifiers x, y, z are spatial variables; every other identifier is a free
 * scalar parameter. The parser always builds the narrowest node category the
 * expression fits: division by a constant, `^` with a non-negative integer
 * literal exponent and functions on constant arguments stay polynomial;
 * anything else (division by x/y/z, sin(x), x^a, x^2.5, …) yields a `GenNode`
 * and the whole expression is classified `general`.
 */
class Parser {
  private tokens: Token[];
  private i = 0;

  constructor(input: string) {
    this.tokens = tokenize(input);
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private next(): Token {
    return this.tokens[this.i++];
  }

  private expect(type: Token['type']): Token {
    const t = this.peek();
    if (t.type !== type)
      throw new ParseError(
        `Expected ${type} but found '${t.value || 'end of input'}' at position ${t.pos}`,
      );
    return this.next();
  }

  parse(): GenNode {
    const node = this.parseExpr();
    if (this.peek().type !== 'eof')
      throw new ParseError(
        `Unexpected '${this.peek().value}' at position ${this.peek().pos}`,
      );
    return node;
  }

  private parseExpr(): GenNode {
    let node = this.parseTerm();
    for (;;) {
      const t = this.peek();
      if (t.type === 'plus') {
        this.next();
        node = A.add(node, this.parseTerm());
      } else if (t.type === 'minus') {
        this.next();
        node = A.sub(node, this.parseTerm());
      } else {
        return node;
      }
    }
  }

  private startsFactor(t: Token): boolean {
    return t.type === 'num' || t.type === 'ident' || t.type === 'lparen';
  }

  private parseTerm(): GenNode {
    let node = this.parseFactor();
    for (;;) {
      const t = this.peek();
      if (t.type === 'star') {
        this.next();
        node = A.mul(node, this.parseFactor());
      } else if (t.type === 'slash') {
        this.next();
        const divisor = this.parseFactor();
        // Constant denominator → stays polynomial; otherwise general division.
        node = A.div(node, A.asConst(divisor) ?? divisor);
      } else if (this.startsFactor(t)) {
        // implicit multiplication, e.g. 4a, xyz, 2(x+1)
        node = A.mul(node, this.parseFactor());
      } else {
        return node;
      }
    }
  }

  private parseFactor(): GenNode {
    if (this.peek().type === 'minus') {
      this.next();
      return A.neg(this.parseFactor());
    }
    return this.parsePower();
  }

  private parsePower(): GenNode {
    const base = this.parseAtom();
    if (this.peek().type === 'caret') {
      this.next();
      const expNode = this.parseFactor();
      // Non-negative integer literal → fast path (repeated multiplication,
      // robust for negative bases). Anything else → general TSL `pow`.
      const exp = this.constExponent(expNode);
      return exp === null ? A.pow(base, expNode) : A.pow(base, exp);
    }
    return base;
  }

  /**
   * Evaluate an exponent subtree as a non-negative integer literal; returns
   * null if it is not one (the power then becomes a general TSL `pow`).
   */
  private constExponent(node: GenNode): number | null {
    const v = this.evalNumeric(node);
    if (v === null || !Number.isInteger(v) || v < 0) return null;
    return v;
  }

  /** Evaluate a subtree if it is purely numeric (no vars, no params). */
  private evalNumeric(node: GenNode): number | null {
    switch (node.kind) {
      case 'num':
        return node.value;
      case 'neg': {
        const a = this.evalNumeric(node.arg);
        return a === null ? null : -a;
      }
      case 'add':
      case 'sub':
      case 'mul':
      case 'div': {
        const a = this.evalNumeric(node.a);
        const b = this.evalNumeric(node.b);
        if (a === null || b === null) return null;
        return node.kind === 'add'
          ? a + b
          : node.kind === 'sub'
            ? a - b
            : node.kind === 'mul'
              ? a * b
              : a / b;
      }
      case 'pow': {
        const base = this.evalNumeric(node.base);
        if (base === null) return null;
        const exp =
          typeof node.exp === 'number' ? node.exp : this.evalNumeric(node.exp);
        return exp === null ? null : base ** exp;
      }
      case 'func': {
        const a = this.evalNumeric(node.arg);
        return a === null ? null : A.FUNCTIONS[node.name].math(a);
      }
      default:
        return null; // var or param
    }
  }

  private parseAtom(): GenNode {
    const t = this.peek();
    if (t.type === 'num') {
      this.next();
      return A.num(Number(t.value));
    }
    if (t.type === 'ident') {
      this.next();
      // Function call, e.g. sqrt(...), sin(...): the identifier is followed by '('.
      if (this.peek().type === 'lparen') {
        return this.parseCall(t.value);
      }
      if (VARS.has(t.value)) return A.variable(t.value as Var);
      return A.param(t.value);
    }
    if (t.type === 'lparen') {
      this.next();
      const node = this.parseExpr();
      this.expect('rparen');
      return node;
    }
    throw new ParseError(
      `Expected a number, name or '(' but found '${t.value || 'end of input'}' at position ${t.pos}`,
    );
  }

  private parseCall(name: string): GenNode {
    this.expect('lparen');
    const argExpr = this.parseExpr();
    this.expect('rparen');
    if (!A.isFuncName(name))
      throw new ParseError(
        `Unknown function '${name}'. Supported: ${Object.keys(A.FUNCTIONS).join(', ')}.`,
      );
    // Constant argument → ConstNode; argument involving x/y/z → GenNode.
    return A.func(name, A.asConst(argExpr) ?? argExpr);
  }
}

/**
 * Parses `input` and classifies the result into the narrowest category:
 * a `constant` expression contains only numbers and parameters (substituted
 * with real numbers at render time); a `polynomial` additionally depends on
 * x, y or z but keeps a well-defined total degree; anything else is a
 * `general` implicit expression, which the renderer approximates with a
 * fixed-degree polynomial interpolant along each ray.
 */
export function parseExpression(input: string): Expression {
  if (input.trim() === '') throw new ParseError('Empty expression.');
  const node = new Parser(input).parse();
  const constant = A.asConst(node);
  if (constant) return { type: 'constant', node: constant };
  const polynomial = A.asPoly(node);
  if (polynomial) return { type: 'polynomial', node: polynomial };
  return { type: 'general', node };
}
