export type TokenType =
  | 'num'
  | 'ident'
  | 'plus'
  | 'minus'
  | 'star'
  | 'slash'
  | 'caret'
  | 'lparen'
  | 'rparen'
  | 'eof';

export interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

export class TokenizeError extends Error {}

const SINGLE: Record<string, TokenType> = {
  '+': 'plus',
  '-': 'minus',
  '*': 'star',
  '/': 'slash',
  '^': 'caret',
  '(': 'lparen',
  ')': 'rparen',
};

/**
 * Splits an expression string into tokens. Supports numbers (with optional
 * decimal point and exponent), identifiers (letters/digits/underscore starting
 * with a letter or underscore) and the arithmetic operators + - * / ^ ( ).
 */
export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  const isDigit = (c: string) => c >= '0' && c <= '9';
  const isAlpha = (c: string) =>
    (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';

  while (i < n) {
    const c = input[i];

    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }

    if (c in SINGLE) {
      tokens.push({ type: SINGLE[c], value: c, pos: i });
      i++;
      continue;
    }

    if (isDigit(c) || c === '.') {
      const start = i;
      while (i < n && isDigit(input[i])) i++;
      if (input[i] === '.') {
        i++;
        while (i < n && isDigit(input[i])) i++;
      }
      if (input[i] === 'e' || input[i] === 'E') {
        i++;
        if (input[i] === '+' || input[i] === '-') i++;
        if (!isDigit(input[i]))
          throw new TokenizeError(`Malformed number at position ${start}`);
        while (i < n && isDigit(input[i])) i++;
      }
      const value = input.slice(start, i);
      if (value === '.')
        throw new TokenizeError(`Unexpected '.' at position ${start}`);
      tokens.push({ type: 'num', value, pos: start });
      continue;
    }

    if (isAlpha(c)) {
      const start = i;
      while (i < n && (isAlpha(input[i]) || isDigit(input[i]))) i++;
      tokens.push({ type: 'ident', value: input.slice(start, i), pos: start });
      continue;
    }

    throw new TokenizeError(`Unexpected character '${c}' at position ${i}`);
  }

  tokens.push({ type: 'eof', value: '', pos: n });
  return tokens;
}
