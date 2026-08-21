import type { ConstNode, Expression, PolyNode, Var } from './ast';
import * as A from './ast';
import { tokenize, type Token } from './tokenizer';

export class ParseError extends Error {}

const VARS: ReadonlySet<string> = new Set(['x', 'y', 'z']);

/**
 * Recursive-descent parser producing a polynomial AST.
 *
 * Grammar (precedence low → high):
 *   expr   := term (('+' | '-') term)*
 *   term   := factor (('*' | '/') factor | factor)*   // juxtaposition = multiply
 *   factor := '-' factor | power
 *   power  := atom ('^' factor)?                       // exponent must be int ≥ 0
 *   atom   := number | ident | '(' expr ')'
 *
 * Identifiers x, y, z are spatial variables; every other identifier is a free
 * scalar parameter. Constness is enforced at parse time: division
 * denominators, `^` exponents and function arguments must be constant in
 * space (ConstNode), keeping the result a polynomial with a well-defined
 * total degree.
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

  parse(): PolyNode {
    const node = this.parseExpr();
    if (this.peek().type !== 'eof')
      throw new ParseError(
        `Unexpected '${this.peek().value}' at position ${this.peek().pos}`,
      );
    return node;
  }

  private parseExpr(): PolyNode {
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

  private parseTerm(): PolyNode {
    let node = this.parseFactor();
    for (;;) {
      const t = this.peek();
      if (t.type === 'star') {
        this.next();
        node = A.mul(node, this.parseFactor());
      } else if (t.type === 'slash') {
        this.next();
        const divisor = A.asConst(this.parseFactor());
        if (!divisor)
          throw new ParseError(
            'Division is only allowed by constants or parameters (result must be a polynomial in x, y, z).',
          );
        node = A.div(node, divisor);
      } else if (this.startsFactor(t)) {
        // implicit multiplication, e.g. 4a, xyz, 2(x+1)
        node = A.mul(node, this.parseFactor());
      } else {
        return node;
      }
    }
  }

  private parseFactor(): PolyNode {
    if (this.peek().type === 'minus') {
      this.next();
      return A.neg(this.parseFactor());
    }
    return this.parsePower();
  }

  private parsePower(): PolyNode {
    const base = this.parseAtom();
    if (this.peek().type === 'caret') {
      this.next();
      const expNode = this.parseFactor();
      const exp = this.constExponent(expNode);
      return A.pow(base, exp);
    }
    return base;
  }

  /** Evaluate an exponent subtree; it must be a non-negative integer literal. */
  private constExponent(node: PolyNode): number {
    const v = this.evalNumeric(node);
    if (v === null)
      throw new ParseError('Exponents must be constant integers (no variables or parameters).');
    if (!Number.isInteger(v) || v < 0)
      throw new ParseError(`Exponent must be a non-negative integer, got ${v}.`);
    return v;
  }

  /** Evaluate a subtree if it is purely numeric (no vars, no params). */
  private evalNumeric(node: PolyNode): number | null {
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
        return base === null ? null : base ** node.exp;
      }
      case 'func': {
        const a = this.evalNumeric(node.arg);
        return a === null ? null : A.FUNCTIONS[node.name].math(a);
      }
      default:
        return null; // var or param
    }
  }

  private parseAtom(): PolyNode {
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

  private parseCall(name: string): ConstNode {
    this.expect('lparen');
    const arg = A.asConst(this.parseExpr());
    this.expect('rparen');
    if (!A.isFuncName(name))
      throw new ParseError(
        `Unknown function '${name}'. Supported: ${Object.keys(A.FUNCTIONS).join(', ')}.`,
      );
    if (!arg)
      throw new ParseError(
        `${name}() may only be applied to constants or parameters, not to x, y or z.`,
      );
    return A.func(name, arg);
  }
}

/**
 * Parses `input` and classifies the result: a `constant` expression contains
 * only numbers and parameters (substituted with real numbers at render time);
 * a `polynomial` expression additionally depends on x, y or z.
 */
export function parseExpression(input: string): Expression {
  if (input.trim() === '') throw new ParseError('Empty expression.');
  const node = new Parser(input).parse();
  const constant = A.asConst(node);
  return constant
    ? { type: 'constant', node: constant }
    : { type: 'polynomial', node };
}
