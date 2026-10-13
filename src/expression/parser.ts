import type { Expression, GenNode, Resolve, Span, Var } from "./ast";
import * as A from "./ast";
import { differentiate } from "./differentiate";
import { ErrorCode, ParseError } from "./errors";
import { tokenize, TokenKind, type Token } from "./tokenizer";

export {
  ErrorCode,
  ParseError,
  TokenizeError,
  formatParseError,
} from "./errors";

const VARS: ReadonlySet<string> = new Set(["x", "y", "z"]);

/**
 * Userdata the parser attaches to every AST node: the source span the node
 * was parsed from, as offsets into the original input (whitespace excluded,
 * so carets align with what the user typed).
 */
export interface SpanData {
  span: Span;
}

/** A named sub-expression definition: `name = expr;`. */
export interface Definition {
  name: string;
  /** Span of the name token. */
  span: Span;
  expr: Expression<SpanData>;
}

/** Result of `parseProgram`: the definitions in source order, then the main expression. */
export interface Program {
  defs: Definition[];
  expr: Expression<SpanData>;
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
  /** Sub-expression definitions in scope (name → narrowed body node). */
  private defs = new Map<string, PNode>();
  /** Resolves a definition name to its body; feeds asConst/asPoly/collectParams. */
  readonly resolve: Resolve<SpanData> = (name) => this.defs.get(name);
  /**
   * Name of the definition whose right-hand side is currently being parsed;
   * `undefined` outside a def body. Feeds the `diff` operator's self-reference
   * guard (differentiation would otherwise fold the param leaf to 0).
   */
  private currentDefName?: string;

  constructor(private input: string) {
    this.tokens = tokenize(input);
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private peek2(): Token {
    return this.tokens[this.i + 1];
  }

  private next(): Token {
    return this.tokens[this.i++];
  }

  private fail(
    message: string,
    code: ErrorCode,
    pos: number,
    end?: number,
  ): never {
    throw new ParseError(message, code, pos, this.input, end);
  }

  private expect(type: TokenKind): Token {
    const t = this.peek();
    if (t.type !== type)
      this.fail(
        `Expected ${type} but found ${t.type === TokenKind.Eof ? "end of input" : `'${t.value}'`}`,
        ErrorCode.ExpectedToken,
        t.start,
        t.end,
      );
    return this.next();
  }

  parse(): PNode {
    const node = this.parseExpr();
    const t = this.peek();
    if (t.type !== TokenKind.Eof)
      this.fail(
        `Unexpected '${t.value}'`,
        ErrorCode.UnexpectedToken,
        t.start,
        t.end,
      );
    return node;
  }

  /**
   * Parse a program: `(IDENT '=' expr ';')* expr`. Definitions are in scope
   * sequentially: a body may reference earlier defs (emitted as `ref` nodes),
   * x/y/z and free parameters, never later defs. The main expression and each
   * body are narrowed with `this.resolve` so refs classify into the category
   * of their definition's body.
   */
  parseProgram(): Program {
    const defs: Definition[] = [];
    for (;;) {
      const t = this.peek();
      if (t.type !== TokenKind.Ident || this.peek2().type !== TokenKind.Equals)
        break;
      const nameTok = this.next();
      const span = { start: nameTok.start, end: nameTok.end };
      if (VARS.has(nameTok.value))
        this.fail(
          `Cannot define '${nameTok.value}' — it is a reserved spatial variable`,
          ErrorCode.ReservedName,
          nameTok.start,
          nameTok.end,
        );
      if (this.defs.has(nameTok.value))
        this.fail(
          `Sub-expression '${nameTok.value}' is already defined`,
          ErrorCode.DuplicateName,
          nameTok.start,
          nameTok.end,
        );
      this.expect(TokenKind.Equals);
      // Track the LHS name so the `diff` operator can catch a direct
      // self-reference before differentiation folds the param leaf to 0.
      this.currentDefName = nameTok.value;
      const node = this.parseExpr();
      this.currentDefName = undefined;
      // `name` is not in scope in its own RHS, so a direct self-reference
      // parses as a param node; catch it here. Transitive cycles cannot
      // occur: a later def already resolves the earlier ones to refs.
      if (this.hasParam(node, nameTok.value))
        this.fail(
          `Sub-expression '${nameTok.value}' references itself`,
          ErrorCode.SelfReference,
          nameTok.start,
          nameTok.end,
        );
      this.expect(TokenKind.Semicolon);
      const expr = this.classify(node);
      this.defs.set(nameTok.value, expr.node);
      defs.push({ name: nameTok.value, span, expr });
    }
    const node = this.parseExpr();
    const t = this.peek();
    if (t.type !== TokenKind.Eof)
      this.fail(
        `Unexpected '${t.value}'`,
        ErrorCode.UnexpectedToken,
        t.start,
        t.end,
      );
    return { defs, expr: this.classify(node) };
  }

  /** Narrow a parsed node to its category, resolving refs through the defs in scope. */
  private classify(node: PNode): Expression<SpanData> {
    const constant = A.asConst(node, this.resolve);
    if (constant) return { type: "constant", node: constant };
    const polynomial = A.asPoly(node, this.resolve);
    if (polynomial) return { type: "polynomial", node: polynomial };
    return { type: "general", node };
  }

  /** True if the subtree contains a param leaf named `name` (direct self-reference check). */
  private hasParam(node: PNode, name: string): boolean {
    switch (node.kind) {
      case "num":
      case "var":
      case "ref":
        return false;
      case "param":
        return node.name === name;
      case "neg":
        return this.hasParam(node.arg, name);
      case "pow": {
        return (
          this.hasParam(node.base, name) ||
          (typeof node.exp !== "number" && this.hasParam(node.exp, name))
        );
      }
      case "func":
        return this.hasParam(node.arg, name);
      case "add":
      case "sub":
      case "mul":
      case "div":
        return this.hasParam(node.a, name) || this.hasParam(node.b, name);
    }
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
          t.end,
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
      case "num":
        return node.value;
      case "neg": {
        const a = this.evalNumeric(node.arg);
        return a === null ? null : -a;
      }
      case "add":
      case "sub":
      case "mul":
      case "div": {
        const a = this.evalNumeric(node.a);
        const b = this.evalNumeric(node.b);
        if (a === null || b === null) return null;
        return node.kind === "add"
          ? a + b
          : node.kind === "sub"
            ? a - b
            : node.kind === "mul"
              ? a * b
              : a / b;
      }
      case "pow": {
        const base = this.evalNumeric(node.base);
        if (base === null) return null;
        const exp =
          typeof node.exp === "number" ? node.exp : this.evalNumeric(node.exp);
        return exp === null ? null : base ** exp;
      }
      case "func": {
        const a = this.evalNumeric(node.arg);
        return a === null ? null : A.FUNCTIONS[node.name].math(a);
      }
      case "ref": {
        const b = this.defs.get(node.name);
        return b ? this.evalNumeric(b) : null;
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
      if (this.defs.has(t.value)) return A.ref(t.value, { span });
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
      `Expected a number, name or '(' but found ${t.type === TokenKind.Eof ? "end of input" : `'${t.value}'`}`,
      ErrorCode.UnexpectedToken,
      t.start,
      t.end,
    );
  }

  private parseCall(nameTok: Token, nameSpan: Span): PNode {
    this.expect(TokenKind.LParen);
    const args = [this.parseExpr()];
    while (this.peek().type === TokenKind.Comma) {
      this.next();
      args.push(this.parseExpr());
    }
    const close = this.expect(TokenKind.RParen);
    const span = { start: nameSpan.start, end: close.end };

    // `diff(expr, var)` — the partial-differentiation operator. It is lowered
    // at parse time to the analytic derivative AST (see `differentiate`), so
    // the operator leaves no trace in the node graph: downstream passes
    // (degree, gradient, TSL compilation) see an ordinary expression.
    if (nameTok.value === "diff") {
      if (args.length !== 2)
        this.fail(
          `Function 'diff' takes exactly 2 arguments (diff(expr, var)), got ${args.length}`,
          ErrorCode.UnknownFunction,
          nameTok.start,
          nameTok.end,
        );
      const v = this.derivativeVar(args[1], nameTok);
      // `differentiate` folds a bare parameter leaf to 0, hiding a direct
      // self-reference (`a = diff(a, x)`); catch it on the raw operand.
      if (
        this.currentDefName !== undefined &&
        this.hasParam(args[0], this.currentDefName)
      )
        this.fail(
          `Sub-expression '${this.currentDefName}' references itself`,
          ErrorCode.SelfReference,
          nameTok.start,
          nameTok.end,
        );
      // `differentiate` synthesizes nodes with no userdata, but the parser
      // reads `spanOf` on every node it combines, so a following operator
      // (`diff(...)^2`, `2*diff(...)`, `diff(...)+1`, …) would crash. Stamp the
      // operator's own source span onto the derivative root.
      const derivative = differentiate(args[0], v, this.resolve);
      return { ...derivative, data: { span } } as PNode;
    }

    if (!A.isFuncName(nameTok.value))
      this.fail(
        `Unknown function '${nameTok.value}'. Supported: ${Object.keys(A.FUNCTIONS).join(", ")}.`,
        ErrorCode.UnknownFunction,
        nameTok.start,
        nameTok.end,
      );
    if (args.length !== 1)
      this.fail(
        `Function '${nameTok.value}' takes exactly 1 argument, got ${args.length}`,
        ErrorCode.UnknownFunction,
        nameTok.start,
        nameTok.end,
      );
    // Constant argument → ConstNode; argument involving x/y/z → GenNode.
    return A.func(nameTok.value, A.asConst(args[0]) ?? args[0], { span });
  }

  /** Require a bare `x`/`y`/`z` node as the `diff` differentiation variable. */
  private derivativeVar(node: PNode, nameTok: Token): Var {
    if (node.kind !== "var")
      this.fail(
        "The differentiation variable in 'diff' must be x, y or z",
        ErrorCode.InvalidDerivativeVariable,
        nameTok.start,
        nameTok.end,
      );
    return node.name;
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
 * (or `TokenizeError`) with a machine-readable `code`, a plain message, and
 * `pos`/`input`/`end` locating the failure on error.
 */
export function parseExpression(input: string): Expression<SpanData> {
  if (input.trim() === "")
    throw new ParseError("Empty expression.", ErrorCode.EmptyExpression);
  const node = new Parser(input).parse();
  const constant = A.asConst(node);
  if (constant) return { type: "constant", node: constant };
  const polynomial = A.asPoly(node);
  if (polynomial) return { type: "polynomial", node: polynomial };
  return { type: "general", node };
}

/**
 * Parses a program: zero or more `name = expr;` definitions followed by the
 * main expression. Scope is sequential: a definition body may reference
 * earlier definitions (emitted as `ref` nodes), x/y/z and free parameters,
 * but never later definitions or itself. Defining `x`/`y`/`z` throws
 * `ReservedName`, defining the same name twice `DuplicateName`, and a direct
 * self-reference `SelfReference`. Throws on any other parse error.
 */
export function parseProgram(input: string): Program {
  if (input.trim() === "")
    throw new ParseError("Empty expression.", ErrorCode.EmptyExpression);
  return new Parser(input).parseProgram();
}
