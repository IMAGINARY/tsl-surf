import type { Expression, GenNode, Span, Var } from './ast';
import * as A from './ast';
import { ErrorCode, ParseError } from './errors';
import { tokenize, TokenKind, type Token } from './tokenizer';

export { ErrorCode, ParseError, TokenizeError } from './errors';

const VARS: ReadonlySet<string> = new Set(['x', 'y', 'z']);

/**
 * Userdata the parser attaches to every AST node: the source span the node
 * was parsed from, as offsets into the original input (whitespace excluded,
 * so carets align with what the user typed).
 */
export interface SpanData {
  span: Span;
}

type PNode = GenNode<SpanData>;

const spanOf = (node: PNode): Span => node.data!.span;
const spanBetween = (a: PNode, b: PNode): SpanData => ({
  span: { start: spanOf(a).start, end: spanOf(b).end },
});

/**
 * Recursive-descent parser producing an expression AST.
 *
 * Grammar (precedence low → high):
 *   expr   := term (('+' | '-') term)*
 *   term   := factor (('*' | '/') factor)*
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
 *
 * Every emitted node carries `data.span` with its source offsets.
 */
class Parser {
  private tokens: Token[];
  private i = 0;

  constructor(private input: string) {
    this.tokens = tokenize(input);
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private next(): Token {
    return this.tokens[this.i++];
  }

  private fail(message: string, code: ErrorCode, pos: number): never {
    throw new ParseError(message, code, pos, this.input);
  }

  private expect(type: TokenKind): Token {
    const t = this.peek();
    if (t.type !== type)
      this.fail(
        `Expected ${type} but found ${t.type === TokenKind.Eof ? 'end of input' : `'${t.value}'`}`,
        ErrorCode.ExpectedToken,
        t.start,
      );
    return this.next();
  }

  parse(): PNode {
    const node = this.parseExpr();
    const t = this.peek();
    if (t.type !== TokenKind.Eof)
      this.fail(`Unexpected '${t.value}'`, ErrorCode.UnexpectedToken, t.start);
    return node;
  }

  private parseExpr(): PNode {
    let node = this.parseTerm();
    for (;;) {
      const t = this.peek();
      if (t.type === TokenKind.Plus) {
        this.next();
        const rhs = this.parseTerm();
        node = A.add(node, rhs, spanBetween(node, rhs));
      } else if (t.type === TokenKind.Minus) {
        this.next();
        const rhs = this.parseTerm();
        node = A.sub(node, rhs, spanBetween(node, rhs));
      } else {
        return node;
      }
    }
  }

  private startsFactor(t: Token): boolean {
    return (
      t.type === TokenKind.Num ||
      t.type === TokenKind.Ident ||
      t.type === TokenKind.LParen
    );
  }

  private parseTerm(): PNode {
    let node = this.parseFactor();
    for (;;) {
      const t = this.peek();
      if (t.type === TokenKind.Star) {
        this.next();
        const rhs = this.parseFactor();
        node = A.mul(node, rhs, spanBetween(node, rhs));
      } else if (t.type === TokenKind.Slash) {
        this.next();
        const rhs = this.parseFactor();
        // Constant denominator → stays polynomial; otherwise general division.
        node = A.div(node, A.asConst(rhs) ?? rhs, spanBetween(node, rhs));
      } else if (this.startsFactor(t)) {
        // No implicit multiplication: juxtaposition is a syntax error.
        this.fail(
          `Missing operator before '${t.value}' — write '*' explicitly (e.g. 4*a, x*y)`,
          ErrorCode.MissingOperator,
          t.start,
        );
      } else {
        return node;
      }
    }
  }

  private parseFactor(): PNode {
    const t = this.peek();
    if (t.type === TokenKind.Minus) {
      this.next();
      const arg = this.parseFactor();
      return A.neg(arg, { span: { start: t.start, end: spanOf(arg).end } });
    }
    return this.parsePower();
  }

  private parsePower(): PNode {
    const base = this.parseAtom();
    if (this.peek().type === TokenKind.Caret) {
      this.next();
      const expNode = this.parseFactor();
      const span = spanBetween(base, expNode);
      // Non-negative integer literal → fast path (repeated multiplication,
      // robust for negative bases). Anything else → general TSL `pow`.
      const exp = this.constExponent(expNode);
      return exp === null ? A.pow(base, expNode, span) : A.pow(base, exp, span);
    }
    return base;
  }

  /**
   * Evaluate an exponent subtree as a non-negative integer literal; returns
   * null if it is not one (the power then becomes a general TSL `pow`).
   */
  private constExponent(node: PNode): number | null {
    const v = this.evalNumeric(node);
    if (v === null || !Number.isInteger(v) || v < 0) return null;
    return v;
  }

  /** Evaluate a subtree if it is purely numeric (no vars, no params). */
  private evalNumeric(node: PNode): number | null {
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

  private parseAtom(): PNode {
    const t = this.peek();
    if (t.type === TokenKind.Num) {
      this.next();
      return A.num(Number(t.value), { span: { start: t.start, end: t.end } });
    }
    if (t.type === TokenKind.Ident) {
      this.next();
      const span = { start: t.start, end: t.end };
      // Function call, e.g. sqrt(...), sin(...): the identifier is followed by '('.
      if (this.peek().type === TokenKind.LParen) {
        return this.parseCall(t, span);
      }
      if (VARS.has(t.value)) return A.variable(t.value as Var, { span });
      return A.param(t.value, { span });
    }
    if (t.type === TokenKind.LParen) {
      const open = this.next();
      const node = this.parseExpr();
      const close = this.expect(TokenKind.RParen);
      // Widen the inner expression's span to include the parentheses.
      node.data = { span: { start: open.start, end: close.end } };
      return node;
    }
    this.fail(
      `Expected a number, name or '(' but found ${t.type === TokenKind.Eof ? 'end of input' : `'${t.value}'`}`,
      ErrorCode.UnexpectedToken,
      t.start,
    );
  }

  private parseCall(nameTok: Token, nameSpan: Span): PNode {
    this.expect(TokenKind.LParen);
    const argExpr = this.parseExpr();
    const close = this.expect(TokenKind.RParen);
    if (!A.isFuncName(nameTok.value))
      this.fail(
        `Unknown function '${nameTok.value}'. Supported: ${Object.keys(A.FUNCTIONS).join(', ')}.`,
        ErrorCode.UnknownFunction,
        nameTok.start,
      );
    const span = { start: nameSpan.start, end: close.end };
    // Constant argument → ConstNode; argument involving x/y/z → GenNode.
    return A.func(nameTok.value, A.asConst(argExpr) ?? argExpr, { span });
  }
}

/**
 * Parses `input` and classifies the result into the narrowest category:
 * a `constant` expression contains only numbers and parameters (substituted
 * with real numbers at render time); a `polynomial` additionally depends on
 * x, y or z but keeps a well-defined total degree; anything else is a
 * `general` implicit expression, which the renderer approximates with a
 * fixed-degree polynomial interpolant along each ray.
 *
 * Every node carries `data.span` with its source offsets. Throws `ParseError`
 * (or `TokenizeError`) with a machine-readable `code` and a caret-annotated
 * message on failure.
 */
export function parseExpression(input: string): Expression<SpanData> {
  if (input.trim() === '')
    throw new ParseError('Empty expression.', ErrorCode.EmptyExpression);
  const node = new Parser(input).parse();
  const constant = A.asConst(node);
  if (constant) return { type: 'constant', node: constant };
  const polynomial = A.asPoly(node);
  if (polynomial) return { type: 'polynomial', node: polynomial };
  return { type: 'general', node };
}
