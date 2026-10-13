import { ErrorCode, TokenizeError } from "./errors";

export enum TokenKind {
  Num = "num",
  Ident = "ident",
  Plus = "plus",
  Minus = "minus",
  Star = "star",
  Slash = "slash",
  Caret = "caret",
  LParen = "lparen",
  RParen = "rparen",
  Semicolon = "semicolon",
  Equals = "equals",
  Comma = "comma",
  Eof = "eof",
}

export interface Token {
  type: TokenKind;
  /** The exact source substring of the token, i.e. input.slice(start, end). */
  value: string;
  /** Offset of the first character in the input. */
  start: number;
  /** Offset one past the last character in the input. */
  end: number;
}

export { TokenizeError } from "./errors";

const SINGLE: Record<string, TokenKind> = {
  "+": TokenKind.Plus,
  "-": TokenKind.Minus,
  "*": TokenKind.Star,
  "/": TokenKind.Slash,
  "^": TokenKind.Caret,
  "(": TokenKind.LParen,
  ")": TokenKind.RParen,
  ";": TokenKind.Semicolon,
  "=": TokenKind.Equals,
  ",": TokenKind.Comma,
};

/**
 * Splits an expression string into tokens. Supports numbers (with optional
 * decimal point and exponent), identifiers (letters/digits/underscore starting
 * with a letter or underscore), the arithmetic operators + - * / ^ ( ), and
 * the sub-expression tokens ; and =.
 * Whitespace is skipped and never part of a token span; `start`/`end` are
 * offsets into the raw input, so carets align with the source the user typed.
 */
export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  const isDigit = (c: string) => c >= "0" && c <= "9";
  const isAlpha = (c: string) =>
    (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";

  while (i < n) {
    const c = input[i];

    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }

    if (c in SINGLE) {
      tokens.push({ type: SINGLE[c], value: c, start: i, end: i + 1 });
      i++;
      continue;
    }

    if (isDigit(c) || c === ".") {
      const start = i;
      while (i < n && isDigit(input[i])) i++;
      if (input[i] === ".") {
        i++;
        while (i < n && isDigit(input[i])) i++;
      }
      if (input[i] === "e" || input[i] === "E") {
        i++;
        if (input[i] === "+" || input[i] === "-") i++;
        if (!isDigit(input[i]))
          throw new TokenizeError(
            "Malformed number: exponent has no digits",
            ErrorCode.MalformedNumber,
            start,
            input,
            i,
          );
        while (i < n && isDigit(input[i])) i++;
      }
      const value = input.slice(start, i);
      if (value === ".")
        throw new TokenizeError(
          "Unexpected '.'",
          ErrorCode.MalformedNumber,
          start,
          input,
          i,
        );
      if (input[i] === ".")
        throw new TokenizeError(
          "Malformed number: second decimal point",
          ErrorCode.MalformedNumber,
          i,
          input,
          i + 1,
        );
      tokens.push({ type: TokenKind.Num, value, start, end: i });
      continue;
    }

    if (isAlpha(c)) {
      const start = i;
      while (i < n && (isAlpha(input[i]) || isDigit(input[i]))) i++;
      tokens.push({
        type: TokenKind.Ident,
        value: input.slice(start, i),
        start,
        end: i,
      });
      continue;
    }

    throw new TokenizeError(
      `Unexpected character '${c}'`,
      ErrorCode.UnexpectedChar,
      i,
      input,
      i + 1,
    );
  }

  tokens.push({ type: TokenKind.Eof, value: "", start: n, end: n });
  return tokens;
}
