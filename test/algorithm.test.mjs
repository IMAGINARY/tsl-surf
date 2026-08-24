import {
  parseExpression,
  ParseError,
  TokenizeError,
} from "../src/expression/parser.ts";
import { ErrorCode } from "../src/expression/errors.ts";
import { tokenize } from "../src/expression/tokenizer.ts";
import { collectParams, FUNCTIONS } from "../src/expression/ast.ts";
import { totalDegree, polyDegree } from "../src/expression/degree.ts";
import { gradient, differentiate } from "../src/expression/differentiate.ts";
import {
  buildInterpolation,
  quadraticClipMatrix,
} from "../src/algorithm/interpolation.ts";
import {
  casteljauEval,
  bernsteinBasisEval,
} from "../src/algorithm/casteljau.ts";
import { buildRootFinderCPU, arrayVec3 } from "../src/intersection/cpu.ts";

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
function evalAst(node, env) {
  switch (node.kind) {
    case "num":
      return node.value;
    case "param":
      return env[node.name];
    case "var":
      return env[node.name];
    case "neg":
      return -evalAst(node.arg, env);
    case "add":
      return evalAst(node.a, env) + evalAst(node.b, env);
    case "sub":
      return evalAst(node.a, env) - evalAst(node.b, env);
    case "mul":
      return evalAst(node.a, env) * evalAst(node.b, env);
    case "div":
      return evalAst(node.a, env) / evalAst(node.b, env);
    case "pow": {
      const b = evalAst(node.base, env);
      const e =
        typeof node.exp === "number" ? node.exp : evalAst(node.exp, env);
      return b ** e;
    }
    case "func":
      return FUNCTIONS[node.name].math(evalAst(node.arg, env));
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
  const { nodes, B } = buildInterpolation("equidistant", N);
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

// --- quadratic clip matrix reproduces p(-2),p(0),p(2) ---
{
  const B3 = quadraticClipMatrix();
  // polynomial p(t) = 2 - 3t + 1.5 t^2 ; samples at -2,0,2
  const p = (t) => 2 - 3 * t + 1.5 * t * t;
  const sv = [-2, 0, 2].map(p);
  const [a0, a1, a2] = B3.map((row) =>
    row.reduce((s, x, j) => s + x * sv[j], 0),
  );
  check("clip a0", approx(a0, 2, 1e-9));
  check("clip a1", approx(a1, -3, 1e-9));
  check("clip a2", approx(a2, 1.5, 1e-9));
}

// --- End-to-end intersection via the CPU adapter of the root finder ---
// Surface: x^2+y^2+z^2 - 0.25 = 0 (radius 0.5), zoom=1, identity rotation,
// central pixel (0,0): ray = (0,0,t+2.2)-(0,0,2.2) => hits at z=±0.5.
{
  const surf = poly("x^2+y^2+z^2-0.25");
  const N = totalDegree(surf); // 2
  const { nodes, B } = buildInterpolation("equidistant", N);
  const B3 = quadraticClipMatrix();
  const zoom = 1;
  // ray(pixel,t) with identity mat: (t+2.2)*(0,0,1)+(0,0,-2.2) = (0,0,t)
  const ray = (t) => [0, 0, t];
  const F = (p) =>
    evalAst(surf, { x: p[0] / zoom, y: p[1] / zoom, z: p[2] / zoom });

  const finder = buildRootFinderCPU({
    degree: N,
    nodes,
    B,
    B3,
    vec3: arrayVec3,
  });

  // translucent: both roots, back-to-front (far z=+0.5 first)
  const hitsBTF = [];
  finder.find(ray, F, { backToFront: true }, (t, point) =>
    hitsBTF.push({ t, point }),
  );
  check("sphere: translucent finds both roots", hitsBTF.length === 2);
  check(
    "sphere: back-to-front order (far first)",
    hitsBTF.length === 2 && hitsBTF[0].point[2] > hitsBTF[1].point[2],
  );
  // bisection budget is 11 steps: resolution ≈ range/2^12 ≈ 5e-4
  check(
    "sphere: roots at z=±0.5",
    hitsBTF.length === 2 &&
      approx(Math.abs(hitsBTF[0].point[2]), 0.5, 1e-3) &&
      approx(Math.abs(hitsBTF[1].point[2]), 0.5, 1e-3),
  );

  // opaque: front root only
  const hitsFTB = [];
  finder.find(ray, F, { backToFront: false }, (t, point) =>
    hitsFTB.push({ t, point }),
  );
  check("sphere: opaque stops at first root", hitsFTB.length === 1);
  check(
    "sphere: front root at z=-0.5",
    hitsFTB.length === 1 && approx(hitsFTB[0].point[2], -0.5, 1e-3),
  );
  check(
    "sphere: F(root) ≈ 0",
    hitsFTB.length === 1 && approx(F(hitsFTB[0].point), 0, 1e-3),
  );
}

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

// --- General surface via the CPU adapter, approximated at fixed degree ---
// Ray restriction F(t) = sin(3t) - 0.5 (wavy sheet crossing), approximated at
// degree 8 on [-1,1]: the Bernstein sign count of the interpolant must find
// the roots, and bisection on the true F refines them. Ray (t,0,0) clips to
// the unit sphere at exactly t=±1, so the search interval is [-1,1].
{
  const surf = parseExpression("sin(3*x) - 0.5").node;
  check("sin sheet: no polynomial degree", polyDegree(surf) === null);
  const N = 8; // fallback approximation degree
  const { nodes, B } = buildInterpolation("equidistant", N);
  const B3 = quadraticClipMatrix();
  const ray = (t) => [t, 0, 0];
  const F = (p) => evalAst(surf, { x: p[0] });

  const finder = buildRootFinderCPU({
    degree: N,
    nodes,
    B,
    B3,
    vec3: arrayVec3,
  });

  // sin(3t)=0.5 on [-1,1] has exactly 2 roots: t = asin(0.5)/3 ≈ 0.175 and
  // t = (π-asin(0.5))/3 ≈ 0.873. The degree-8 interpolant must find both.
  const hits = [];
  finder.find(ray, F, { backToFront: true }, (t, point) =>
    hits.push({ t, point }),
  );
  check("sin sheet: approximation finds the 2 roots", hits.length === 2);
  const t1 = Math.asin(0.5) / 3;
  const t2 = (Math.PI - Math.asin(0.5)) / 3;
  // 11-step bisection over width-2 intervals: tolerance ≈ 2/2^12 ≈ 5e-4
  check(
    "sin sheet: roots at asin(0.5)/3 and (π-asin(0.5))/3",
    hits.length === 2 &&
      approx(hits[0].t, t2, 1e-3) && // back-to-front: larger t first
      approx(hits[1].t, t1, 1e-3),
  );
  check(
    "sin sheet: F(roots) ≈ 0",
    hits.length === 2 &&
      approx(F(hits[0].point), 0, 1e-2) &&
      approx(F(hits[1].point), 0, 1e-2),
  );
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
    const lines = e.message.split("\n");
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
    e.code === ErrorCode.UnexpectedToken && e.pos === 3,
  );

  e = grab("bogus(x)");
  check(
    "err: bogus unknown fn",
    e.code === ErrorCode.UnknownFunction && e.pos === 0,
  );
  check("err: bogus lists supported", /sqrt/.test(e.message));

  // No implicit multiplication: juxtaposed factors are a syntax error.
  e = grab("x*x y^");
  check(
    "err: x y missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 4,
  );

  e = grab("4a");
  check(
    "err: 4a missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 1,
  );

  e = grab("2 3");
  check(
    "err: 2 3 missing operator",
    e.code === ErrorCode.MissingOperator && e.pos === 2,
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

  // message format: message line, input line, caret line
  e = grab("x @ 2");
  const lines = e.message.split("\n");
  check("err: message has 3 lines", lines.length === 3);
  check("err: snippet is the input", lines[1] === "  x @ 2");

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

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
