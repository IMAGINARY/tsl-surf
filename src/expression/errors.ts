/**
 * Errors raised while turning expression text into an AST, plus the machine-
 * readable codes the UI uses to pick display names/styling. `pos`/`input`
 * locate the failure inside the source string. The message itself is plain;
 * `formatParseError` reconstructs the snippet with a caret under the
 * offending character from `pos`/`input` for consumers that render it.
 */

export enum ErrorCode {
  /** Tokenizer: a character that cannot start any token (e.g. `@`). */
  UnexpectedChar = "unexpected-char",
  /** Tokenizer: a number literal that is not well-formed (`1e+`, `1.2.3`, `.`). */
  MalformedNumber = "malformed-number",
  /** Parser: a token that cannot continue the expression at this point. */
  UnexpectedToken = "unexpected-token",
  /** Parser: a specific token kind was required but something else was found. */
  ExpectedToken = "expected-token",
  /** Parser: two factors placed side by side without an explicit operator. */
  MissingOperator = "missing-operator",
  /** Parser: call to a function that is not in the supported list. */
  UnknownFunction = "unknown-function",
  /** Parser: the input is empty or only whitespace. */
  EmptyExpression = "empty-expression",
  /** Semantic: the expression contains no x/y/z, so it describes no surface. */
  NotASurface = "not-a-surface",
  /** Semantic: `x`, `y` or `z` used as a sub-expression name. */
  ReservedName = "reserved-name",
  /** Semantic: a sub-expression name defined twice. */
  DuplicateName = "duplicate-name",
  /** Semantic: a name used in its own definition's right-hand side. */
  SelfReference = "self-reference",
  /** Semantic: `diff` used with a differentiation variable that is not x/y/z. */
  InvalidDerivativeVariable = "invalid-derivative-variable",
}

/** Render `message` followed by the input line and a caret under `pos`. */
function formatError(message: string, input: string, pos: number): string {
  const col = Math.max(0, Math.min(pos, input.length));
  return `${message}\n  ${input}\n  ${" ".repeat(col)}^`;
}

/**
 * Reconstruct the caret-annotated snippet for a `ParseError` from the
 * `pos`/`input` it stored. Returns the plain message when the failure has no
 * locatable range (e.g. an empty or non-surface expression).
 */
export function formatParseError(error: ParseError): string {
  return error.pos !== undefined && error.input !== undefined
    ? formatError(error.message, error.input, error.pos)
    : error.message;
}

export class ParseError extends Error {
  readonly code: ErrorCode;
  readonly pos?: number;
  readonly input?: string;
  /**
   * Offset just past the end of the offending source range. `pos` alone is a
   * point; `[pos, end)` is the span the UI highlights. Undefined when the
   * failure has no locatable range (e.g. an empty or non-surface expression).
   */
  readonly end?: number;

  constructor(
    message: string,
    code: ErrorCode,
    pos?: number,
    input?: string,
    end?: number,
  ) {
    super(message);
    this.name = "ParseError";
    this.code = code;
    this.pos = pos;
    this.input = input;
    this.end = end;
  }
}

export class TokenizeError extends ParseError {
  constructor(
    message: string,
    code: ErrorCode,
    pos: number,
    input: string,
    end?: number,
  ) {
    super(message, code, pos, input, end);
    this.name = "TokenizeError";
  }
}
