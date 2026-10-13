import {
  parseExpression,
  parseProgram,
  ParseError,
  TokenizeError,
  formatParseError,
} from "../src/expression/parser.ts";
import { ErrorCode } from "../src/expression/errors.ts";
import { tokenize, TokenKind } from "../src/expression/tokenizer.ts";
import * as A from "../src/expression/ast.ts";
import {
  collectParams,
  FUNCTIONS,
  asConst,
  asPoly,
  isConstantInSpace,
} from "../src/expression/ast.ts";
import { totalDegree, polyDegree } from "../src/expression/degree.ts";
import {
  gradient,
  differentiate,
  differentiateProgram,
} from "../src/expression/differentiate.ts";
import {
  generateNodes,
  bernsteinInterpolationMatrix,
  NodeType,
} from "../src/algorithm/interpolation.ts";
import { casteljauEval } from "../src/algorithm/casteljau.ts";
import {
  BASIC_STATE_VERSION,
  validateBasicStateShape,
} from "../src/basic/serialize.ts";
import { paddingViewOffset } from "../src/basic/viewport.ts";
import { runJsurfTests } from "./jsurf.test.mjs";
import {
  PERSIST_KEY,
  loadState,
  saveState,
  clearState,
} from "../src/basic/dev-persist.ts";

let failed = 0;
function check(name, cond) {
  if (!cond) {
    console.error("FAIL:", name);
    failed++;
  } else {
    console.log("ok  :", name);
  }
}
function approx(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

// --- CPU evaluator mirroring compile-tsl semantics ---
// defs: optional map of sub-expression name -> definition body node (refs).
function evalAst(node, env, defs = {}) {
  switch (node.kind) {
    case "num":
      return node.value;
    case "param":
      return env[node.name];
    case "var":
      return env[node.name];
    case "ref":
      return evalAst(defs[node.name], env, defs);
    case "neg":
      return -evalAst(node.arg, env, defs);
    case "add":
      return evalAst(node.a, env, defs) + evalAst(node.b, env, defs);
    case "sub":
      return evalAst(node.a, env, defs) - evalAst(node.b, env, defs);
    case "mul":
      return evalAst(node.a, env, defs) * evalAst(node.b, env, defs);
    case "div":
      return evalAst(node.a, env, defs) / evalAst(node.b, env, defs);
    case "pow": {
      const b = evalAst(node.base, env, defs);
      const e =
        typeof node.exp === "number" ? node.exp : evalAst(node.exp, env, defs);
      return b ** e;
    }
    case "func":
      return FUNCTIONS[node.name].math(evalAst(node.arg, env, defs));
  }
}

// Unwrap a parsed expression that must be polynomial (test shorthand).
function poly(src) {
  const e = parseExpression(src);
  if (e.type !== "polynomial") throw new Error(`expected polynomial: ${src}`);
  return e.node;
}

// --- parser / degree / params ---
const ast = poly("x^2+y^2+z^2+x*y*z-4*a");
check("degree cubic = 3", totalDegree(ast) === 3);
check("params = {a}", [...collectParams(ast)].join(",") === "a");
check("explicit mult 4*a*x", totalDegree(poly("4*a*x")) === 1);
check("sphere degree 2", totalDegree(poly("x^2+y^2+z^2-1")) === 2);

// --- expression classification (constant vs polynomial) ---
{
  check("constant: pure number", parseExpression("3/4").type === "constant");
  check(
    "constant: params + funcs",
    parseExpression("a^2 + sqrt(b)").type === "constant",
  );
  check(
    "constant: folded",
    parseExpression("sin(0) * (a-1)").type === "constant",
  );
  check("polynomial: var", parseExpression("x^2 - a").type === "polynomial");
  check(
    "polynomial: mixed",
    parseExpression("x*y - sqrt(a*a+1)").type === "polynomial",
  );
  // constant node contains no var, recursively
  const c = parseExpression("sqrt(a+b) * c^2");
  let hasVar = false;
  const walk = (n) => {
    if (n.kind === "var") hasVar = true;
    for (const k of ["arg", "a", "b", "base"]) if (n[k]) walk(n[k]);
  };
  walk(c.node);
  check("constant: subtree is var-free", !hasVar);
  // polynomial node evaluates like before
  const p = parseExpression("x^2 - a");
  check(
    "polynomial: node usable",
    approx(evalAst(p.node, { x: 2, a: 1 }), 3, 1e-12),
  );
}

// --- sub-expression ref nodes (ast machinery; parser support is step 3) ---
{
  const envOf = (defs) => (name) => defs[name];

  // node kind + ctor
  const r = A.ref("p");
  check("ref: kind", r.kind === "ref");
  check("ref: name", r.name === "p");

  // asConst narrowing with environment
  const c1 = asConst(A.ref("n"), envOf({ n: A.num(6) }));
  check("asConst ref: const body narrows", c1 !== null);
  check(
    "asConst ref: stays a ref (body not inlined)",
    c1 !== null && c1.kind === "ref" && c1.name === "n",
  );
  check("asConst ref: no resolver -> null", asConst(A.ref("n")) === null);
  check(
    "asConst ref: unknown name -> null",
    asConst(A.ref("n"), envOf({})) === null,
  );
  check(
    "asConst ref: spatial body -> null",
    asConst(A.ref("p"), envOf({ p: A.variable("x") })) === null,
  );

  // asPoly narrowing with environment
  const p1 = asPoly(
    A.add(A.ref("p"), A.variable("z")),
    envOf({ p: A.mul(A.variable("x"), A.variable("y")) }),
  );
  check("asPoly ref: poly body narrows", p1 !== null);
  check(
    "asPoly ref: ref child survives",
    p1 !== null && p1.kind === "add" && p1.a.kind === "ref",
  );
  check(
    "asPoly ref: general body -> null",
    asPoly(A.ref("g"), envOf({ g: A.func("sin", A.variable("x")) })) === null,
  );
  check("asPoly ref: no resolver -> null", asPoly(A.ref("p")) === null);

  // collectParams resolves refs transitively through the environment
  const chain = envOf({
    n: A.param("a"),
    m: A.add(A.param("b"), A.ref("n")),
  });
  const out = collectParams(A.add(A.ref("n"), A.ref("m")), new Set(), chain);
  check(
    "collectParams ref: transitive {a,b}",
    out.size === 2 && out.has("a") && out.has("b"),
  );
  const bare = collectParams(A.ref("n"));
  check("collectParams ref: no resolver adds nothing", bare.size === 0);

  // isConstantInSpace honors the resolver too
  check(
    "isConstantInSpace ref: const def",
    isConstantInSpace(A.ref("n"), envOf({ n: A.num(6) })) === true,
  );
  check(
    "isConstantInSpace ref: spatial def",
    isConstantInSpace(A.ref("p"), envOf({ p: A.variable("x") })) === false,
  );

  // new error codes exist
  check("ErrorCode.ReservedName", ErrorCode.ReservedName === "reserved-name");
  check(
    "ErrorCode.DuplicateName",
    ErrorCode.DuplicateName === "duplicate-name",
  );
  check(
    "ErrorCode.SelfReference",
    ErrorCode.SelfReference === "self-reference",
  );
}

// division by variable is now a general expression (was previously rejected)
check("1/x classifies as general", parseExpression("1/x").type === "general");
check(
  "1/x evaluates",
  approx(evalAst(parseExpression("1/x").node, { x: 2 }), 0.5, 1e-12),
);

// --- sqrt() on parameters ---
{
  const s = poly("x^2+y^2+z^2-sqrt(a)");
  check("sqrt: degree unaffected (=2)", totalDegree(s) === 2);
  check("sqrt: param collected", [...collectParams(s)].join(",") === "a");
  const env = { x: 0.2, y: 0.1, z: -0.3, a: 4 };
  check(
    "sqrt: evaluates (sqrt(4)=2)",
    approx(evalAst(s, env), 0.2 ** 2 + 0.1 ** 2 + 0.3 ** 2 - 2, 1e-12),
  );
  const [gx] = gradient(s);
  check(
    "sqrt: d/dx ignores sqrt term",
    approx(evalAst(gx, env), 2 * env.x, 1e-12),
  );
  const s2 = poly("x*y - sqrt(a*a + 1)");
  check(
    "sqrt: compound arg ok",
    approx(evalAst(s2, { x: 2, y: 3, a: 2 }), 6 - Math.sqrt(5), 1e-12),
  );
  let sqrtGeneral = parseExpression("sqrt(x) + y");
  check(
    "sqrt: sqrt(x) is general, not an error",
    sqrtGeneral.type === "general",
  );
  check(
    "sqrt: general sqrt(x)+y evaluates",
    approx(evalAst(sqrtGeneral.node, { x: 4, y: 1 }), 3, 1e-12),
  );
  let fnRejected = false;
  try {
    parseExpression("bogus(a) + x");
  } catch {
    fnRejected = true;
  }
  check("reject unknown function bogus()", fnRejected);
}

// --- generic unary functions on constant/parameter arguments ---
{
  const env = { x: 0.5, y: -0.2, z: 0.1, a: 0.5, b: 2 };
  const cases = [
    ["x - sin(a)", 0.5 - Math.sin(0.5)],
    ["y + cos(a)", -0.2 + Math.cos(0.5)],
    ["z*exp(b)", 0.1 * Math.exp(2)],
    ["x + log(b)", 0.5 + Math.log(2)],
    ["x + abs(0-b)", 0.5 + 2],
    ["y + tanh(a)", -0.2 + Math.tanh(0.5)],
    ["z + atan(b)", 0.1 + Math.atan(2)],
    ["x + floor(b*1.4)", 0.5 + Math.floor(2.8)],
  ];
  for (const [src, want] of cases) {
    const s = poly(src);
    check(`fn: ${src} degree stays 1`, totalDegree(s) === 1);
    check(`fn: ${src} evaluates`, approx(evalAst(s, env), want, 1e-12));
    const [gx] = gradient(s);
    // spatial derivative must ignore the constant-in-space function term
    const expectDx = src.startsWith("x") ? 1 : 0;
    check(`fn: ${src} d/dx correct`, approx(evalAst(gx, env), expectDx, 1e-12));
  }
  // numeric folding through a function still yields a constant AST
  check(
    "fn: fold cos(0)=1",
    approx(evalAst(poly("x + cos(0)"), env), 0.5 + 1, 1e-12),
  );
  // functions of x/y/z classify as general (no longer rejected)
  for (const src of ["sin(x)+y", "exp(x*y)", "log(z)"]) {
    check(`fn: ${src} is general`, parseExpression(src).type === "general");
  }
}

// --- differentiation vs finite differences ---
{
  const env = { x: 0.3, y: -0.7, z: 0.5, a: 1 };
  const [gx, gy, gz] = gradient(ast);
  const h = 1e-6;
  const f = (e) => evalAst(ast, e);
  const fdX =
    (f({ ...env, x: env.x + h }) - f({ ...env, x: env.x - h })) / (2 * h);
  const fdY =
    (f({ ...env, y: env.y + h }) - f({ ...env, y: env.y - h })) / (2 * h);
  const fdZ =
    (f({ ...env, z: env.z + h }) - f({ ...env, z: env.z - h })) / (2 * h);
  check("dF/dx matches FD", approx(evalAst(gx, env), fdX, 1e-5));
  check("dF/dy matches FD", approx(evalAst(gy, env), fdY, 1e-5));
  check("dF/dz matches FD", approx(evalAst(gz, env), fdZ, 1e-5));
  check(
    "d/dx of param a = 0",
    evalAst(differentiate(ast, "x"), env) !== undefined,
  );
}

// --- Bernstein interpolation matrix round-trips polynomial values ---
{
  const N = 3;
  const nodes = generateNodes(NodeType.equidistant, N);
  const B = bernsteinInterpolationMatrix(nodes);
  check("cubic nodes count", nodes.length === N + 1);
  // random Bernstein coeffs -> sample at nodes -> B should recover coeffs
  const coeffs = [0.7, -1.3, 2.1, 0.4];
  const samples = nodes.map((t) => casteljauEval(coeffs, t));
  const recovered = B.map((row) =>
    row.reduce((s, bij, j) => s + bij * samples[j], 0),
  );
  check(
    "B recovers Bernstein coeffs",
    coeffs.every((c, i) => approx(c, recovered[i], 1e-6)),
  );
}

// NOTE: end-to-end intersection tests run on the GPU (npm run test:gpu,
// test/gpu/). The root finder has a single TSL implementation; there is no
// CPU adapter to exercise here.

// --- general (non-polynomial) expressions ---
{
  // classification
  check("general: sin(x)+y", parseExpression("sin(x)+y").type === "general");
  check("general: 1/(1+x^2)", parseExpression("1/(1+x^2)").type === "general");
  check(
    "general: x^a (param exponent)",
    parseExpression("x^a").type === "general",
  );
  check(
    "general: x^0.5 (non-integer exponent)",
    parseExpression("x^0.5").type === "general",
  );
  check(
    "general: x^(1/2) folds to non-integer",
    parseExpression("x^(1/2)").type === "general",
  );
  check(
    "general: x^-1 folds to negative int",
    parseExpression("x^-1").type === "general",
  );
  check(
    "polynomial: x^2 stays polynomial",
    parseExpression("x^2-y").type === "polynomial",
  );
  check(
    "polynomial: x^(1+1) folds to int",
    parseExpression("x^(1+1)-y").type === "polynomial",
  );
  check(
    "polynomial: div by param",
    parseExpression("x/a - y").type === "polynomial",
  );

  // polyDegree: null for general, degree for polynomial
  check(
    "polyDegree: sin(x)+y → null",
    polyDegree(parseExpression("sin(x)+y").node) === null,
  );
  check(
    "polyDegree: 1/x → null",
    polyDegree(parseExpression("1/x").node) === null,
  );
  check(
    "polyDegree: x^a → null",
    polyDegree(parseExpression("x^a").node) === null,
  );
  check(
    "polyDegree: x^2+y → 2",
    polyDegree(parseExpression("x^2+y").node) === 2,
  );
  check(
    "totalDegree: still works on polynomials",
    totalDegree(poly("x^2*y+z")) === 3,
  );

  // params collected through general constructs
  check(
    "general: params through func/div/pow",
    [...collectParams(parseExpression("sin(a*x) + 1/(b+y) + z^c").node)]
      .sort()
      .join(",") === "a,b,c",
  );

  // unknown function still rejected
  let fnRejected = false;
  try {
    parseExpression("bogus(x)");
  } catch {
    fnRejected = true;
  }
  check("reject unknown function bogus(x)", fnRejected);

  // evaluation
  const env = { x: 0.5, y: -0.2, z: 0.1, a: 2 };
  const cases = [
    ["sin(x)+y", Math.sin(0.5) - 0.2],
    ["1/(1+x^2)", 1 / 1.25],
    ["x^a", 0.25],
    ["x^0.5", Math.sqrt(0.5)],
    ["tanh(x*y) + z", Math.tanh(-0.1) + 0.1],
  ];
  for (const [src, want] of cases) {
    check(
      `general: ${src} evaluates`,
      approx(evalAst(parseExpression(src).node, env), want, 1e-12),
    );
  }

  // differentiation vs finite differences on general expressions
  const fd = (node, env, v) => {
    const h = 1e-6;
    return (
      (evalAst(node, { ...env, [v]: env[v] + h }) -
        evalAst(node, { ...env, [v]: env[v] - h })) /
      (2 * h)
    );
  };
  const diffCases = [
    "sin(x*y)+z",
    "1/(1+x^2)",
    "x^2.5", // positive base at env
    "tanh(x) + cos(y*z)",
    "exp(x) / (1 + y^2)",
    "sqrt(x + 1)",
  ];
  const denv = { x: 0.7, y: 0.4, z: -0.3, a: 2 };
  for (const src of diffCases) {
    const e = parseExpression(src);
    const [gx, gy, gz] = gradient(e.node);
    check(
      `grad ${src}: dx`,
      approx(evalAst(gx, denv), fd(e.node, denv, "x"), 1e-4),
    );
    check(
      `grad ${src}: dy`,
      approx(evalAst(gy, denv), fd(e.node, denv, "y"), 1e-4),
    );
    check(
      `grad ${src}: dz`,
      approx(evalAst(gz, denv), fd(e.node, denv, "z"), 1e-4),
    );
  }
  // general pow with variable exponent
  const pe = parseExpression("(x+1)^a");
  const [pgx] = gradient(pe.node);
  check(
    "grad (x+1)^a: dx",
    approx(evalAst(pgx, denv), fd(pe.node, denv, "x"), 1e-4),
  );
}

// --- General surface classification (GPU suite tests root-finding on it) ---
{
  const surf = parseExpression("sin(3*x) - 0.5").node;
  check("sin sheet: no polynomial degree", polyDegree(surf) === null);
}

// --- error reporting: codes, positions, caret snippets, spans ---
{
  const grab = (src) => {
    try {
      parseExpression(src);
      return null;
    } catch (e) {
      return e;
    }
  };
  const caretCol = (e) => {
    const lines = formatParseError(e).split("\n");
    return lines.length >= 3 ? lines[2].indexOf("^") - 2 : -1; // -2: 2-space indent
  };

  // tokenizer errors
  let e = grab("x @ 2");
  check("err: @ is TokenizeError", e instanceof TokenizeError);
  check("err: TokenizeError is a ParseError", e instanceof ParseError);
  check("err: @ code", e.code === ErrorCode.UnexpectedChar);
  check("err: @ caret column", caretCol(e) === 2 && e.pos === 2);

  e = grab("1e+");
  check(
    "err: 1e+ malformed",
    e.code === ErrorCode.MalformedNumber && caretCol(e) === 0,
  );

  e = grab("x + 1.2.3");
  check(
    "err: 1.2.3 malformed at second dot",
    e.code === ErrorCode.MalformedNumber && e.pos === 7,
  );

  e = grab(". ");
  check(
    "err: lone dot malformed",
    e.code === ErrorCode.MalformedNumber && e.pos === 0,
  );

  // parser errors
  e = grab("(x");
  check(
    "err: (x expected rparen",
    e.code === ErrorCode.ExpectedToken && e.pos === 2,
  );
  check("err: (x mentions rparen", /rparen/.test(e.message.split("\n")[0]));

  e = grab("x +");
  check(
    "err: x + unexpected eof",
    e.code === ErrorCode.UnexpectedToken && e.pos === 3 && e.end === 3,
  );

  e = grab("bogus(x)");
  check(
    "err: bogus unknown fn",
    e.code === ErrorCode.UnknownFunction && e.pos === 0 && e.end === 5,
  );
  check("err: bogus lists supported", /sqrt/.test(e.message));

  // No implicit multiplication: juxtaposed factors are a syntax error.
  e = grab("x*x y^");
  check(
    "err: x y missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 4 && e.end === 5,
  );

  e = grab("4a");
  check(
    "err: 4a missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 1 && e.end === 2,
  );

  e = grab("2 3");
  check(
    "err: 2 3 missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 2 && e.end === 3,
  );

  e = grab("2(x+1)");
  check(
    "err: 2(x+1) missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 1,
  );

  // 'xyz' parses as ONE multi-letter parameter (constant), not x*y*z —
  // multiplication must be explicit: x*y*z.
  check(
    "xyz is a single param (constant)",
    parseExpression("xyz").type === "constant",
  );

  e = grab("   ");
  check(
    "err: whitespace-only is empty",
    e.code === ErrorCode.EmptyExpression && e.pos === undefined,
  );

  e = grab("x + 2)");
  check(
    "err: stray rparen",
    e.code === ErrorCode.UnexpectedToken && e.pos === 5,
  );

  // message is plain; the caret snippet is reconstructed on demand from
  // the error's stored pos/input.
  e = grab("x @ 2");
  check(
    "err: message is plain (no input/caret)",
    !e.message.includes("\n") && !e.message.includes("x @ 2"),
  );
  const formatted = formatParseError(e);
  const lines = formatted.split("\n");
  check("err: formatted has 3 lines", lines.length === 3);
  check("err: snippet is the input", lines[1] === "  x @ 2");
  check("err: formatted caret column", caretCol(e) === 2);

  // token spans skip whitespace
  const toks = tokenize("  1.5 +ab ");
  check(
    "tok: num span",
    toks[0].start === 2 && toks[0].end === 5 && toks[0].value === "1.5",
  );
  check("tok: plus span", toks[1].start === 6 && toks[1].end === 7);
  check(
    "tok: ident span",
    toks[2].start === 7 && toks[2].end === 9 && toks[2].value === "ab",
  );
  check("tok: eof at end", toks[3].start === 10 && toks[3].end === 10);

  // sub-expression tokens: ';' and '='
  const subt = tokenize("n=6; x^n");
  check(
    "tok: sub ident n",
    subt[0].type === TokenKind.Ident &&
      subt[0].value === "n" &&
      subt[0].start === 0 &&
      subt[0].end === 1,
  );
  check(
    "tok: sub equals",
    subt[1].type === TokenKind.Equals &&
      subt[1].value === "=" &&
      subt[1].start === 1 &&
      subt[1].end === 2,
  );
  check(
    "tok: sub num 6",
    subt[2].type === TokenKind.Num &&
      subt[2].value === "6" &&
      subt[2].start === 2 &&
      subt[2].end === 3,
  );
  check(
    "tok: sub semicolon",
    subt[3].type === TokenKind.Semicolon &&
      subt[3].value === ";" &&
      subt[3].start === 3 &&
      subt[3].end === 4,
  );
  check(
    "tok: sub ident x",
    subt[4].type === TokenKind.Ident &&
      subt[4].value === "x" &&
      subt[4].start === 5 &&
      subt[4].end === 6,
  );
  check(
    "tok: sub caret",
    subt[5].type === TokenKind.Caret &&
      subt[5].start === 6 &&
      subt[5].end === 7,
  );
  check(
    "tok: sub ident n 2",
    subt[6].type === TokenKind.Ident &&
      subt[6].value === "n" &&
      subt[6].start === 7 &&
      subt[6].end === 8,
  );
  check(
    "tok: sub eof",
    subt[7].type === TokenKind.Eof && subt[7].start === 8 && subt[7].end === 8,
  );

  // AST spans: root covers the trimmed expression, children line up with tokens
  const root = parseExpression("x + 2*y").node;
  check("span: root", root.data.span.start === 0 && root.data.span.end === 7);
  check(
    "span: rhs mul",
    root.b.data.span.start === 4 && root.b.data.span.end === 7,
  );
  check(
    "span: y leaf",
    root.b.b.data.span.start === 6 && root.b.b.data.span.end === 7,
  );

  const neg = parseExpression(" -( x) ").node;
  check(
    "span: unary minus starts at -",
    neg.data.span.start === 1 && neg.data.span.end === 6,
  );

  const call = parseExpression("sin(x) + 1").node;
  check(
    "span: func node",
    call.a.data.span.start === 0 && call.a.data.span.end === 6,
  );

  const pow = parseExpression("x^2 + 1").node;
  check(
    "span: pow node",
    pow.a.data.span.start === 0 && pow.a.data.span.end === 3,
  );

  // differentiated nodes are synthetic: no userdata
  const [gx] = gradient(parseExpression("x^2 + y").node);
  check("span: differentiated nodes have no data", gx.data === undefined);
}

// --- sub-expression programs (parseProgram) ---
{
  const defsEnv = (prog) =>
    Object.fromEntries(prog.defs.map((d) => [d.name, d.expr.node]));
  const countRefs = (node) => {
    let n = node.kind === "ref" ? 1 : 0;
    for (const k of ["arg", "a", "b", "base"])
      if (node[k]) n += countRefs(node[k]);
    if (node.exp && typeof node.exp !== "number") n += countRefs(node.exp);
    return n;
  };
  const grabProgram = (src) => {
    try {
      parseProgram(src);
      return null;
    } catch (e) {
      return e;
    }
  };

  // 1. constant def used as exponent
  let prog = parseProgram("n=6; x^n + y^n + z^n - 1");
  check("prog1: one def", prog.defs.length === 1);
  check("prog1: def name n", prog.defs[0].name === "n");
  check("prog1: def body constant", prog.defs[0].expr.type === "constant");
  check("prog1: main polynomial", prog.expr.type === "polynomial");
  // x^n folds to pow(x, 6) via the constant-ref exponent fast path — no refs
  // remain in the exponent; refs stay only where bodies are not numeric.
  check("prog1: exponents folded, no refs", countRefs(prog.expr.node) === 0);
  check(
    "prog1: eval at origin",
    approx(evalAst(prog.expr.node, { x: 0, y: 0, z: 0 }, defsEnv(prog)), -1),
  );
  check(
    "prog1: eval on unit sphere",
    approx(evalAst(prog.expr.node, { x: 1, y: 0, z: 0 }, defsEnv(prog)), 0),
  );

  // 2. polynomial def
  prog = parseProgram("p=x^2+y^2; p+z^2-1");
  check("prog2: def polynomial", prog.defs[0].expr.type === "polynomial");
  check("prog2: main polynomial", prog.expr.type === "polynomial");
  check("prog2: main refs p once", countRefs(prog.expr.node) === 1);
  check(
    "prog2: eval at (0,0,1)",
    approx(evalAst(prog.expr.node, { x: 0, y: 0, z: 1 }, defsEnv(prog)), 0),
  );
  check(
    "prog2: eval at origin",
    approx(evalAst(prog.expr.node, { x: 0, y: 0, z: 0 }, defsEnv(prog)), -1),
  );

  // 3. spatial general def
  prog = parseProgram("g=sin(x); g+y");
  check("prog3: def general", prog.defs[0].expr.type === "general");
  check("prog3: main general", prog.expr.type === "general");

  // 4. defs are not params; unresolved names stay params
  prog = parseProgram("k=2; x^k + c");
  const resolve4 = (n) => prog.defs.find((d) => d.name === n)?.expr.node;
  const params4 = [
    ...collectParams(prog.expr.node, new Set(), resolve4),
  ].sort();
  check("prog4: params = [c]", params4.length === 1 && params4[0] === "c");

  // 5. chained defs
  prog = parseProgram("a=2; b=a*3; b+x");
  check("prog5: two defs", prog.defs.length === 2);
  check("prog5: b body references a", countRefs(prog.defs[1].expr.node) === 1);
  check(
    "prog5: eval at x=0",
    approx(evalAst(prog.expr.node, { x: 0 }, defsEnv(prog)), 6),
  );

  // 6. integer fast path through a constant ref exponent
  prog = parseProgram("n=6; x^n");
  check(
    "prog6: x^n is pow with exp 6",
    prog.expr.node.kind === "pow" && prog.expr.node.exp === 6,
  );

  // 7. program errors
  let e = grabProgram("x=1; x");
  check(
    "prog err: reserved x",
    e instanceof ParseError && e.code === ErrorCode.ReservedName && e.pos === 0,
  );

  e = grabProgram("y=2; x");
  check(
    "prog err: reserved y",
    e.code === ErrorCode.ReservedName && e.pos === 0,
  );

  e = grabProgram("n=1; n=2; x");
  check(
    "prog err: duplicate n",
    e.code === ErrorCode.DuplicateName && e.pos === 5,
  );

  e = grabProgram("a=a+1; x");
  check(
    "prog err: self reference",
    e.code === ErrorCode.SelfReference && e.pos === 0,
  );

  let exprErr = null;
  try {
    parseExpression("n=6; x");
  } catch (err) {
    exprErr = err;
  }
  check(
    "prog err: parseExpression rejects defs",
    exprErr !== null &&
      exprErr.code === ErrorCode.UnexpectedToken &&
      exprErr.pos === 1,
  );

  // 8. spans
  prog = parseProgram("n = 6; x");
  const sp = prog.defs[0].span;
  check("prog spans: def name", sp.start === 0 && sp.end === 1);
  check(
    "prog spans: def body",
    prog.defs[0].expr.node.data.span.start === 4 &&
      prog.defs[0].expr.node.data.span.end === 5,
  );
  check(
    "prog spans: main",
    prog.expr.node.data.span.start === 7 && prog.expr.node.data.span.end === 8,
  );

  // 10. no main expression
  e = grabProgram("n=6;");
  check("prog err: missing main throws", e !== null);

  // 11. empty main at leading semicolon
  e = grabProgram(";x");
  check(
    "prog err: ;x unexpected token",
    e !== null && e.code === ErrorCode.UnexpectedToken,
  );

  // --- shared-defs composition (multi-surface, ticket 04) ---
  // rebuild() concatenates `shared; row` per surface; these tests pin the
  // composition semantics that the multi-surface UI relies on.
  const shared = "r=x^2+y^2;";
  const compose = (row) => parseProgram(shared + " " + row);

  // 12. shared def visible in a row; refs classify (r polynomial)
  prog = compose("r+z^2-1");
  check("shared: row sees r", countRefs(prog.expr.node) === 1);
  check("shared: main polynomial", prog.expr.type === "polynomial");
  check(
    "shared: eval at origin",
    approx(evalAst(prog.expr.node, { x: 0, y: 0, z: 0 }, defsEnv(prog)), -1),
  );

  // 13. row-local defs allowed alongside shared
  prog = compose("s=r*2; s+z");
  check(
    "shared+local: 2 defs in scope",
    prog.defs.length === 2 && prog.defs[1].name === "s",
  );
  check(
    "shared+local: eval at origin",
    approx(evalAst(prog.expr.node, { x: 0, y: 0, z: 0 }, defsEnv(prog)), 0),
  );

  // 14. row-local name colliding with a shared def errors
  e = grabProgram(shared + " r=1; r+x");
  check(
    "shared+local: collision = duplicate-name",
    e !== null && e.code === ErrorCode.DuplicateName,
  );

  // 15. params unify across shared + row (an identifier anywhere is one
  // parameter): shared def uses a, row main uses a too.
  const sharedA = "q=a*x;";
  prog = parseProgram(sharedA + " q+a*y");
  const resolveShared = (n) => prog.defs.find((d) => d.name === n)?.expr.node;
  const paramsShared = [
    ...collectParams(prog.expr.node, new Set(), resolveShared),
    ...prog.defs.flatMap((d) => [
      ...collectParams(d.expr.node, new Set(), resolveShared),
    ]),
  ];
  check(
    "shared: unified param namespace = [a]",
    new Set(paramsShared).size === 1 && paramsShared.includes("a"),
  );

  // 16. degree looks through shared refs (r quadratic + z^2 → degree 2)
  check(
    "shared: degree through ref",
    polyDegree(
      compose("r+z^2-1").expr.node,
      (n) => compose("r+z^2-1").defs.find((d) => d.name === n)?.expr.node,
    ) === 2,
  );

  // 17. shared-only defs block parses with a dummy main (rebuild's trick)
  prog = parseProgram("r=x^2+y^2; 0");
  check(
    "shared-only: dummy main",
    prog.defs.length === 1 && prog.expr.type === "constant",
  );
}

// --- sub-expression resolution in degree + differentiation (step 4) ---
{
  const progEnv = (src) => {
    const p = parseProgram(src);
    const defs = Object.fromEntries(p.defs.map((d) => [d.name, d.expr.node]));
    const resolve = (name) => defs[name];
    return { p, defs, resolve };
  };
  const fdDef = (node, env, v, defs) => {
    const h = 1e-6;
    return (
      (evalAst(node, { ...env, [v]: env[v] + h }, defs) -
        evalAst(node, { ...env, [v]: env[v] - h }, defs)) /
      (2 * h)
    );
  };
  const countRefsIn = (node) => {
    let n = node.kind === "ref" ? 1 : 0;
    for (const k of ["arg", "a", "b", "base"])
      if (node[k]) n += countRefsIn(node[k]);
    if (node.exp && typeof node.exp !== "number") n += countRefsIn(node.exp);
    return n;
  };

  // a) degree through refs
  let { p, resolve } = progEnv("p=x^2+y^2; p+z^2-1");
  check(
    "ref degree: p+z^2-1 unresolved → null",
    polyDegree(p.expr.node) === null,
  );
  check(
    "ref degree: p+z^2-1 with resolve = 2",
    polyDegree(p.expr.node, resolve) === 2,
  );

  ({ p, resolve } = progEnv("q=x^2; r=q+y^2; r+z^2-1"));
  check(
    "ref degree: chained q→r with resolve = 2",
    polyDegree(p.expr.node, resolve) === 2,
  );
  check(
    "ref degree: chained main stays polynomial",
    p.expr.type === "polynomial",
  );
  check(
    "ref degree: totalDegree with resolve = 2",
    totalDegree(p.expr.node, resolve) === 2,
  );

  ({ p, resolve } = progEnv("g=sin(x); g+y"));
  check(
    "ref degree: general def → null",
    polyDegree(p.expr.node, resolve) === null,
  );

  ({ p, resolve } = progEnv("a=x; b=a*a; c=b*b; c-1"));
  check(
    "ref degree: a=x,b=a*a,c=b*b → 4",
    polyDegree(p.expr.node, resolve) === 4,
  );

  // b) differentiation through refs (finite differences vs evalAst with defs)
  const gradCases = [
    ["p=x^2+y^2; p+z^2-1", { x: 0.3, y: -0.7, z: 0.5 }],
    ["k=2; x^k*y + z", { x: 0.5, y: 0.7, z: -0.1 }],
    ["r=x*y; s=r*z; s+x", { x: 0.4, y: 0.5, z: 0.6 }],
    ["p=x^2+y^2; p^2+z", { x: 0.3, y: -0.7, z: 0.5 }],
  ];
  for (const [src, env] of gradCases) {
    const { p, defs, resolve } = progEnv(src);
    const [gx, gy, gz] = gradient(p.expr.node, resolve);
    for (const [v, g] of [
      ["x", gx],
      ["y", gy],
      ["z", gz],
    ]) {
      check(
        `ref grad ${src}: d${v}`,
        approx(evalAst(g, env, defs), fdDef(p.expr.node, env, v, defs), 1e-4),
      );
    }
  }

  // surviving refs in the derivative tree: d(p^2)/dx keeps ref(p)
  {
    const { p, defs, resolve } = progEnv("p=x^2+y^2; p^2+z");
    const dx = differentiate(p.expr.node, "x", resolve);
    check("ref grad: derivative keeps ref(p)", countRefsIn(dx) >= 1);
    check(
      "ref grad: derivative evaluates with defs",
      approx(
        evalAst(dx, { x: 0.3, y: -0.7, z: 0.5 }, defs),
        fdDef(p.expr.node, { x: 0.3, y: -0.7, z: 0.5 }, "x", defs),
        1e-4,
      ),
    );
  }

  // c) unresolved ref still throws
  let unresolvedThrew = false;
  try {
    differentiate(A.ref("nope"), "x");
  } catch {
    unresolvedThrew = true;
  }
  check("ref diff: unresolved ref throws", unresolvedThrew);
}

// --- memoized program differentiation (reverse-mode over the def graph) ---
{
  const progEnv = (src) => {
    const p = parseProgram(src);
    const defs = Object.fromEntries(p.defs.map((d) => [d.name, d.expr.node]));
    const resolve = (name) => defs[name];
    return { p, defs, resolve };
  };
  const fdDef = (node, env, v, defs) => {
    const h = 1e-6;
    return (
      (evalAst(node, { ...env, [v]: env[v] + h }, defs) -
        evalAst(node, { ...env, [v]: env[v] - h }, defs)) /
      (2 * h)
    );
  };
  // full eval env: user defs + synthesized derivative defs (name -> body)
  const fullDefs = (p, derivDefs) => ({
    ...Object.fromEntries(p.defs.map((d) => [d.name, d.expr.node])),
    ...Object.fromEntries(derivDefs.map((d) => [d.name, d.node])),
  });

  // a) gradient is correct (finite differences), refs resolve to deriv defs
  const cases = [
    ["p=x^2+y^2; p+z^2-1", { x: 0.3, y: -0.7, z: 0.5 }],
    ["k=2; x^k*y + z", { x: 0.5, y: 0.7, z: -0.1 }],
    ["r=x*y; s=r*z; s+x", { x: 0.4, y: 0.5, z: 0.6 }],
    ["a=x+y; b=a*a; c=b*b; c", { x: 0.4, y: 0.3, z: 0.0 }],
    ["g=sin(x); g*y + z", { x: 0.6, y: 0.8, z: -0.2 }],
  ];
  for (const [src, env] of cases) {
    const { p } = progEnv(src);
    const userDefs = p.defs.map((d) => ({ name: d.name, node: d.expr.node }));
    const { grad, derivDefs } = differentiateProgram(userDefs, p.expr.node);
    const all = fullDefs(p, derivDefs);
    for (const [i, v] of ["x", "y", "z"].entries()) {
      check(
        `dprog ${src}: d${v}`,
        approx(
          evalAst(grad[i], env, all),
          fdDef(p.expr.node, env, v, all),
          1e-4,
        ),
      );
    }
  }

  // b) memoization: def-chain derivative count grows linearly, not 2^depth.
  //    a=x+y; b=a*a; c=b*b; ... (k defs) → ≤ 3k deriv defs (z-derivatives are
  //    constant 0 here, so exactly 2k materialize). The naive inline path
  //    re-emits each def's derivative per ref occurrence → 2^(k-1) copies.
  const treeSize = (node) => {
    let n = 1;
    for (const key of ["arg", "a", "b", "base"])
      if (node[key]) n += treeSize(node[key]);
    if (node.exp && typeof node.exp !== "number") n += treeSize(node.exp);
    return n;
  };
  let prevInline = null;
  for (const k of [2, 3, 4, 5]) {
    const names = ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, k);
    const src =
      names
        .map((n, i) =>
          i === 0 ? `${n}=x+y` : `${n}=${names[i - 1]}*${names[i - 1]}`,
        )
        .join("; ") + `; ${names[k - 1]}`;
    const { p, resolve } = progEnv(src);
    const userDefs = p.defs.map((d) => ({ name: d.name, node: d.expr.node }));
    const { grad, derivDefs } = differentiateProgram(userDefs, p.expr.node);
    // linear: exactly 2k here (z-derivatives are constant 0 and dropped), ≤ 3k
    check(
      `dprog chain k=${k}: ≤ ${3 * k} deriv defs (linear)`,
      derivDefs.length <= 3 * k && derivDefs.length === 2 * k,
    );
    // memoized dx stays tiny (a chain of shared refs), inline dx ≥ doubles
    const inlineSize = treeSize(gradient(p.expr.node, resolve)[0]);
    if (prevInline !== null)
      check(
        `dprog chain k=${k}: inline dx grows ≥2× (exponential)`,
        inlineSize >= 2 * prevInline,
      );
    prevInline = inlineSize;
    check(
      `dprog chain k=${k}: memoized dx tree stays small`,
      treeSize(grad[0]) <= 8,
    );
    // and the memoized gradient is still correct at depth (finite differences)
    const all = fullDefs(p, derivDefs);
    const env = { x: 0.2, y: 0.1, z: 0 };
    check(
      `dprog chain k=${k}: dx correct`,
      approx(
        evalAst(grad[0], env, all),
        fdDef(p.expr.node, env, "x", all),
        1e-4,
      ),
    );
  }

  // c) synthesized names use the $ separator and cannot collide with user defs
  {
    let dollarRejected = false;
    try {
      parseProgram("a$dx = x; a$dx");
    } catch (e) {
      dollarRejected = e instanceof TokenizeError;
    }
    check("dprog: $ rejected in user identifiers", dollarRejected);
  }
}

// --- diff(expr, var): partial-differentiation operator ---------------------
{
  const env = { x: 0.3, y: -0.7, z: 0.5, a: 2 };
  const fd = (node, e, v) => {
    const h = 1e-6;
    return (
      (evalAst(node, { ...e, [v]: e[v] + h }) -
        evalAst(node, { ...e, [v]: e[v] - h })) /
      (2 * h)
    );
  };

  // value: matches the analytic derivative of the same expression + FD
  for (const [src, ref, v] of [
    ["diff(x^2+y^2+z^2, x)", "x^2+y^2+z^2", "x"],
    ["diff(x^2+y^2+z^2, y)", "x^2+y^2+z^2", "y"],
    ["diff(x^2+y^2+z^2, z)", "x^2+y^2+z^2", "z"],
    ["diff(x^3*y+z, x)", "x^3*y+z", "x"],
    ["diff(sin(x)+y, x)", "sin(x)+y", "x"],
  ]) {
    const got = parseExpression(src).node;
    const refNode = parseExpression(ref).node;
    const want = differentiate(refNode, v);
    check(
      `diff ${src} = d/d${v}`,
      approx(evalAst(got, env), evalAst(want, env), 1e-9),
    );
    check(
      `diff ${src} matches FD`,
      approx(evalAst(got, env), fd(refNode, env, v), 1e-4),
    );
  }

  // classification/degree survive the operator
  const g = parseExpression("diff(x^2+y^2+z^2, x)");
  check("diff: result is polynomial", g.type === "polynomial");
  check("diff: degree drops to 1", totalDegree(g.node) === 1);
  check(
    "diff: general result stays general",
    parseExpression("diff(exp(x), x)").type === "general",
  );
  check(
    "diff: 3*y w.r.t. x is constant 0",
    parseExpression("diff(3*y, x)").type === "constant",
  );

  // higher order via nesting
  const h2 = parseExpression("diff(diff(x^3, x), x)");
  check(
    "diff: second derivative 6*x",
    approx(evalAst(h2.node, env), 6 * env.x, 1e-9),
  );

  // the derivative result must survive further operators (span regression):
  // synthetic derivative nodes carry no userdata, so combining one with ^, *
  // or + must not crash on a missing span.
  for (const [src, val] of [
    ["diff(x^2, x)^2 - 1", 4 * env.x * env.x - 1],
    ["2*diff(x^2, x)", 4 * env.x],
    ["diff(x^2, x) + diff(y^2, y)", 2 * env.x + 2 * env.y],
  ]) {
    check(
      `diff: operator after diff (${src})`,
      approx(evalAst(parseExpression(src).node, env), val, 1e-9),
    );
  }

  // through sub-expression refs (inline)
  const p = parseProgram("p=x^2+y^2; diff(p, x)");
  check(
    "diff: through a ref",
    approx(evalAst(p.expr.node, env), 2 * env.x, 1e-9),
  );

  // parameters stay symbolic coefficients
  const pa = parseExpression("diff(a*x + x^2, x)").node;
  check(
    "diff: keeps param a",
    approx(evalAst(pa, env), env.a + 2 * env.x, 1e-9),
  );

  // errors
  const expectCode = (src, code, name) => {
    let got;
    try {
      parseExpression(src);
    } catch (e) {
      got = e instanceof ParseError ? e.code : undefined;
    }
    check(name, got === code);
  };
  expectCode(
    "diff(x, t)",
    ErrorCode.InvalidDerivativeVariable,
    "diff: non-xyz variable",
  );
  expectCode(
    "diff(x, 2)",
    ErrorCode.InvalidDerivativeVariable,
    "diff: numeric variable",
  );
  expectCode("diff(x)", ErrorCode.UnknownFunction, "diff: too few arguments");
  expectCode(
    "diff(x, y, z)",
    ErrorCode.UnknownFunction,
    "diff: too many arguments",
  );
  expectCode(
    "sin(x, y)",
    ErrorCode.UnknownFunction,
    "unary function: too many arguments",
  );

  // self-reference through the operator is caught (differentiation would fold
  // the bare param leaf to 0, hiding it from the post-parse check)
  {
    let code;
    try {
      parseProgram("a = diff(a, x); a");
    } catch (e) {
      code = e instanceof ParseError ? e.code : undefined;
    }
    check("diff: self-reference rejected", code === ErrorCode.SelfReference);
  }

  // non-regression: `diff` stays usable as a bare parameter name
  check(
    "diff: bare param stays a parameter",
    parseExpression("diff*x + 1").type === "polynomial",
  );
  check(
    "diff: bare param collected",
    [...collectParams(parseExpression("diff*x+y").node)].includes("diff"),
  );
}

// --- BasicRenderer state wire schema ---------------------------------------

{
  const valid = {
    version: "1",
    equation: "x^2+y^2+z^2-1",
    parameters: { a: 0.5 },
    positiveColor: "#b37a75",
    negativeColor: "#d6113f",
    opacity: 1,
    backgroundColor: "#ffffff",
    backgroundOpacity: 1,
    fov: 0,
    scale: 0.66,
    rotation: { w: 1, x: 0, y: 0, z: 0 },
  };
  const schemaFail = (value, reason, name) => {
    const r = validateBasicStateShape(value);
    check(name, r.ok === false && r.reason === reason);
  };

  const ok = validateBasicStateShape(valid);
  check("bstate: valid document accepted", ok.ok === true);
  check(
    "bstate: fields carried through",
    ok.ok &&
      ok.state.equation === valid.equation &&
      ok.state.parameters.a === 0.5 &&
      ok.state.positiveColor === "#b37a75" &&
      ok.state.rotation.w === 1 &&
      ok.state.scale === 0.66,
  );
  check(
    "bstate: round-trips through JSON",
    validateBasicStateShape(JSON.parse(JSON.stringify(valid))).ok === true,
  );

  // version discrimination
  schemaFail(
    { ...valid, version: undefined },
    "version",
    "bstate: missing version",
  );
  schemaFail({ ...valid, version: 1 }, "version", "bstate: non-string version");
  schemaFail(
    { ...valid, version: "2" },
    "version",
    "bstate: unsupported version",
  );
  schemaFail(null, "schema", "bstate: null rejected");
  schemaFail([], "schema", "bstate: array rejected");
  check(
    "bstate: BASIC_STATE_VERSION is the supported one",
    validateBasicStateShape({ version: BASIC_STATE_VERSION }).ok === true,
  );

  // field validation
  schemaFail(
    { ...valid, positiveColor: "red" },
    "schema",
    "bstate: named color rejected",
  );
  schemaFail(
    { ...valid, positiveColor: "#gggggg" },
    "schema",
    "bstate: bad hex rejected",
  );
  schemaFail(
    { ...valid, opacity: NaN },
    "schema",
    "bstate: NaN opacity rejected",
  );
  schemaFail(
    { ...valid, scale: Infinity },
    "schema",
    "bstate: Infinity scale rejected",
  );
  schemaFail(
    { ...valid, fov: "0" },
    "schema",
    "bstate: non-numeric fov rejected",
  );
  schemaFail(
    { ...valid, parameters: { a: 0.5, b: "x" } },
    "schema",
    "bstate: non-numeric parameter rejected",
  );
  schemaFail(
    { ...valid, parameters: [0.5] },
    "schema",
    "bstate: array parameters rejected",
  );
  schemaFail(
    { ...valid, rotation: { w: 1, x: 0, y: 0 } },
    "schema",
    "bstate: rotation missing key rejected",
  );
  schemaFail(
    { ...valid, rotation: { w: 1, x: 0, y: 0, z: NaN } },
    "schema",
    "bstate: non-finite rotation rejected",
  );

  // optional fields + unknown fields
  const partial = validateBasicStateShape({ version: "1", extra: 42 });
  check(
    "bstate: only version present -> partial ok, unknown ignored",
    partial.ok === true &&
      Object.keys(partial.state).length === 1 &&
      partial.state.version === "1",
  );
  const shortHex = validateBasicStateShape({
    ...valid,
    positiveColor: "#abc",
  });
  check("bstate: #rgb accepted", shortHex.ok === true);
}

// --- BasicUI padding -> camera view offset --------------------------------
{
  check(
    "viewport: zero padding -> null",
    paddingViewOffset(200, 100, { left: 0, right: 0, top: 0, bottom: 0 }) ===
      null,
  );
  check(
    "viewport: degenerate size -> null",
    paddingViewOffset(0, 100, { left: 1, right: 0, top: 0, bottom: 0 }) ===
      null,
  );

  // three's view-offset mapping (perspective and orthographic share it):
  // x' = fullWidth*(x+1)/view.width - 2*offsetX/view.width - 1,
  // y' = 1 - (fullHeight - 2*offsetY)/view.height + y*fullHeight/view.height.
  const mapX = (o, x, full) =>
    (full * (x + 1)) / o.width - (2 * o.offsetX) / o.width - 1;
  const mapY = (o, y, full) =>
    1 - (full - 2 * o.offsetY) / o.height + (y * full) / o.height;
  // Slope of the NDC affine: equal x/y slopes = uniform scale = the circle
  // stays round (a uniform NDC scale is a uniform pixel scale).
  const slopeX = (o, full) => mapX(o, 0.5, full) - mapX(o, -0.5, full);
  const slopeY = (o, full) => mapY(o, 0.5, full) - mapY(o, -0.5, full);

  // Symmetric padding on a landscape viewport: s = inner min / viewport min.
  const s = paddingViewOffset(200, 100, {
    left: 10,
    right: 10,
    top: 10,
    bottom: 10,
  });
  const sc = (100 - 20) / 100; // min(180,80)/min(200,100) = 0.8
  check("viewport: uniform scale width", approx(s.width, 200 / sc));
  check("viewport: uniform scale height", approx(s.height, 100 / sc));
  check("viewport: symmetric centre x", approx(mapX(s, 0, 200), 0));
  check("viewport: symmetric centre y", approx(mapY(s, 0, 100), 0));
  check(
    "viewport: symmetric uniform slope (round)",
    approx(slopeX(s, 200), slopeY(s, 100), 1e-9) &&
      approx(slopeX(s, 200), sc, 1e-9),
  );

  // Asymmetric padding: uniform scale with a shift toward the larger padding.
  const a = paddingViewOffset(200, 100, {
    left: 30,
    right: 10,
    top: 5,
    bottom: 15,
  });
  const as = 80 / 100; // min(160,80)/min(200,100)
  const atx = (30 - 10) / 200;
  const aty = (15 - 5) / 100;
  check(
    "viewport: asymmetric uniform slope (round)",
    approx(slopeX(a, 200), as, 1e-9) && approx(slopeY(a, 100), as, 1e-9),
  );
  for (const x of [-1, -0.25, 0, 0.5, 1]) {
    check(
      `viewport: asymmetric x affine at ${x}`,
      approx(mapX(a, x, 200), as * x + atx, 1e-9),
    );
  }
  for (const y of [-1, -0.25, 0, 0.5, 1]) {
    check(
      `viewport: asymmetric y affine at ${y}`,
      approx(mapY(a, y, 100), as * y + aty, 1e-9),
    );
  }

  // Square viewport, huge padding on one side: must stay round (this is the
  // regression — independent x/y scaling stretched it to a 4:1 ellipse).
  const ext = paddingViewOffset(400, 400, {
    left: 300,
    right: 0,
    top: 0,
    bottom: 0,
  });
  const es = 100 / 400; // min(100,400)/min(400,400)
  check(
    "viewport: one-sided padding stays round",
    approx(slopeX(ext, 400), es, 1e-9) && approx(slopeY(ext, 400), es, 1e-9),
  );
  check(
    "viewport: one-sided padding centred in inner rect",
    approx(mapX(ext, 0, 400), (300 - 0) / 400, 1e-9) &&
      approx(mapY(ext, 0, 400), 0),
  );

  // Extreme non-square viewport with symmetric padding: stays round.
  const wide = paddingViewOffset(2000, 200, {
    left: 20,
    right: 20,
    top: 20,
    bottom: 20,
  });
  const ws = (200 - 40) / 200; // min(1960,160)/min(2000,200)
  check(
    "viewport: extreme aspect stays round",
    approx(slopeX(wide, 2000), ws, 1e-9) && approx(slopeY(wide, 200), ws, 1e-9),
  );

  // Padding larger than the viewport clamps to 1px instead of collapsing.
  const clamped = paddingViewOffset(10, 10, {
    left: 50,
    right: 50,
    top: 50,
    bottom: 50,
  });
  check(
    "viewport: over-padding clamps to 1px",
    Number.isFinite(clamped.width) &&
      Number.isFinite(clamped.height) &&
      clamped.width > 0 &&
      clamped.height > 0,
  );
}

// --- dev-persist: one-shot snapshot load/save/clear ------------------------
{
  const makeStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  };

  const wire = {
    version: "1",
    equation: "x^2+y^2+z^2-1",
    parameters: { a: 0.5 },
    positiveColor: "#b37a75",
    negativeColor: "#d6113f",
    opacity: 1,
    backgroundColor: "#ffffff",
    backgroundOpacity: 1,
    fov: 0,
    scale: 0.66,
    rotation: { w: 1, x: 0, y: 0, z: 0 },
  };
  const snapshot = {
    renderer: wire,
    ui: { panelWidth: 512, panelHidden: true, captureFormat: "image/png" },
  };

  // round-trip + one-shot consume
  {
    const s = makeStorage();
    saveState(s, snapshot);
    check("dpersist: save writes the key", s.getItem(PERSIST_KEY) !== null);
    const loaded = loadState(s);
    check("dpersist: load returns the snapshot", loaded !== null);
    check(
      "dpersist: renderer round-trips",
      loaded !== null &&
        loaded.renderer.equation === wire.equation &&
        loaded.renderer.scale === 0.66,
    );
    check(
      "dpersist: ui round-trips",
      loaded !== null &&
        loaded.ui.panelWidth === 512 &&
        loaded.ui.panelHidden === true,
    );
    check(
      "dpersist: load consumes the key (one-shot)",
      s.getItem(PERSIST_KEY) === null,
    );
    check("dpersist: second load is empty", loadState(s) === null);
  }

  // absent key
  check("dpersist: absent key -> null", loadState(makeStorage()) === null);

  // malformed payloads are cleared and ignored
  for (const bad of ["not json", "[]", "{}", '{"renderer":3}', "null"]) {
    const s = makeStorage();
    s.setItem(PERSIST_KEY, bad);
    check(
      `dpersist: malformed ${JSON.stringify(bad)} -> null`,
      loadState(s) === null,
    );
    check(
      `dpersist: malformed ${JSON.stringify(bad)} consumes the key`,
      s.getItem(PERSIST_KEY) === null,
    );
  }

  // ui is optional
  {
    const s = makeStorage();
    saveState(s, { renderer: wire });
    const loaded = loadState(s);
    check("dpersist: ui optional", loaded !== null && loaded.ui === undefined);
  }

  // custom key isolates storage
  {
    const s = makeStorage();
    saveState(s, snapshot, "custom");
    check("dpersist: custom key written", s.getItem("custom") !== null);
    check("dpersist: default key untouched", loadState(s) === null);
    check("dpersist: custom key load", loadState(s, "custom") !== null);
  }

  // clear removes the key
  {
    const s = makeStorage();
    saveState(s, snapshot);
    clearState(s);
    check("dpersist: clear removes the key", s.getItem(PERSIST_KEY) === null);
  }

  // storage failures never throw
  {
    const throwing = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("denied");
      },
      removeItem() {
        throw new Error("denied");
      },
    };
    let threw = false;
    try {
      check("dpersist: load throws-safe -> null", loadState(throwing) === null);
      saveState(throwing, snapshot);
      clearState(throwing);
    } catch {
      threw = true;
    }
    check("dpersist: storage errors swallowed", !threw);
  }
}

runJsurfTests(check, approx);

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
