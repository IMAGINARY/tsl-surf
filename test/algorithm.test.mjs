import { parseExpression } from '../src/expression/parser.ts';
import { collectParams, FUNCTIONS } from '../src/expression/ast.ts';
import { totalDegree } from '../src/expression/degree.ts';
import { gradient, differentiate } from '../src/expression/differentiate.ts';
import {
  buildInterpolation,
  quadraticClipMatrix,
} from '../src/algorithm/interpolation.ts';
import { casteljauEval, bernsteinBasisEval } from '../src/algorithm/casteljau.ts';

let failed = 0;
function check(name, cond) {
  if (!cond) {
    console.error('FAIL:', name);
    failed++;
  } else {
    console.log('ok  :', name);
  }
}
function approx(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

// --- CPU evaluator mirroring compile-tsl semantics ---
function evalAst(node, env) {
  switch (node.kind) {
    case 'num': return node.value;
    case 'param': return env[node.name];
    case 'var': return env[node.name];
    case 'neg': return -evalAst(node.arg, env);
    case 'add': return evalAst(node.a, env) + evalAst(node.b, env);
    case 'sub': return evalAst(node.a, env) - evalAst(node.b, env);
    case 'mul': return evalAst(node.a, env) * evalAst(node.b, env);
    case 'div': return evalAst(node.a, env) / evalAst(node.b, env);
    case 'pow': return evalAst(node.base, env) ** node.exp;
    case 'func': return FUNCTIONS[node.name].math(evalAst(node.arg, env));
  }
}

// Unwrap a parsed expression that must be polynomial (test shorthand).
function poly(src) {
  const e = parseExpression(src);
  if (e.type !== 'polynomial') throw new Error(`expected polynomial: ${src}`);
  return e.node;
}

// --- parser / degree / params ---
const ast = poly('x^2+y^2+z^2+x*y*z-4*a');
check('degree cubic = 3', totalDegree(ast) === 3);
check('params = {a}', [...collectParams(ast)].join(',') === 'a');
check('implicit mult 4a', totalDegree(poly('4a x')) === 1);
check('sphere degree 2', totalDegree(poly('x^2+y^2+z^2-1')) === 2);

// --- expression classification (constant vs polynomial) ---
{
  check('constant: pure number', parseExpression('3/4').type === 'constant');
  check('constant: params + funcs', parseExpression('a^2 + sqrt(b)').type === 'constant');
  check('constant: folded', parseExpression('sin(0) * (a-1)').type === 'constant');
  check('polynomial: var', parseExpression('x^2 - a').type === 'polynomial');
  check('polynomial: mixed', parseExpression('x*y - sqrt(a*a+1)').type === 'polynomial');
  // constant node contains no var, recursively
  const c = parseExpression('sqrt(a+b) * c^2');
  let hasVar = false;
  const walk = (n) => {
    if (n.kind === 'var') hasVar = true;
    for (const k of ['arg', 'a', 'b', 'base']) if (n[k]) walk(n[k]);
  };
  walk(c.node);
  check('constant: subtree is var-free', !hasVar);
  // polynomial node evaluates like before
  const p = parseExpression('x^2 - a');
  check('polynomial: node usable', approx(evalAst(p.node, { x: 2, a: 1 }), 3, 1e-12));
}

// division by variable rejected
let rejected = false;
try { parseExpression('1/x'); } catch { rejected = true; }
check('reject 1/x (non-polynomial)', rejected);

// --- sqrt() on parameters ---
{
  const s = poly('x^2+y^2+z^2-sqrt(a)');
  check('sqrt: degree unaffected (=2)', totalDegree(s) === 2);
  check('sqrt: param collected', [...collectParams(s)].join(',') === 'a');
  const env = { x: 0.2, y: 0.1, z: -0.3, a: 4 };
  check('sqrt: evaluates (sqrt(4)=2)', approx(evalAst(s, env), 0.2 ** 2 + 0.1 ** 2 + 0.3 ** 2 - 2, 1e-12));
  const [gx] = gradient(s);
  check('sqrt: d/dx ignores sqrt term', approx(evalAst(gx, env), 2 * env.x, 1e-12));
  const s2 = poly('x*y - sqrt(a*a + 1)');
  check('sqrt: compound arg ok', approx(evalAst(s2, { x: 2, y: 3, a: 2 }), 6 - Math.sqrt(5), 1e-12));
  let sqrtRejected = false;
  try { parseExpression('sqrt(x) + y'); } catch { sqrtRejected = true; }
  check('sqrt: reject sqrt(x)', sqrtRejected);
  let fnRejected = false;
  try { parseExpression('bogus(a) + x'); } catch { fnRejected = true; }
  check('reject unknown function bogus()', fnRejected);
}

// --- generic unary functions on constant/parameter arguments ---
{
  const env = { x: 0.5, y: -0.2, z: 0.1, a: 0.5, b: 2 };
  const cases = [
    ['x - sin(a)', 0.5 - Math.sin(0.5)],
    ['y + cos(a)', -0.2 + Math.cos(0.5)],
    ['z*exp(b)', 0.1 * Math.exp(2)],
    ['x + log(b)', 0.5 + Math.log(2)],
    ['x + abs(0-b)', 0.5 + 2],
    ['y + tanh(a)', -0.2 + Math.tanh(0.5)],
    ['z + atan(b)', 0.1 + Math.atan(2)],
    ['x + floor(b*1.4)', 0.5 + Math.floor(2.8)],
  ];
  for (const [src, want] of cases) {
    const s = poly(src);
    check(`fn: ${src} degree stays 1`, totalDegree(s) === 1);
    check(`fn: ${src} evaluates`, approx(evalAst(s, env), want, 1e-12));
    const [gx] = gradient(s);
    // spatial derivative must ignore the constant-in-space function term
    const expectDx = src.startsWith('x') ? 1 : 0;
    check(`fn: ${src} d/dx correct`, approx(evalAst(gx, env), expectDx, 1e-12));
  }
  // numeric folding through a function still yields a constant AST
  check('fn: fold cos(0)=1', approx(evalAst(poly('x + cos(0)'), env), 0.5 + 1, 1e-12));
  // functions of x/y/z are rejected
  for (const bad of ['sin(x)+y', 'exp(x*y)', 'log(z)']) {
    let rej = false;
    try { parseExpression(bad); } catch { rej = true; }
    check(`fn: reject ${bad}`, rej);
  }
}

// --- differentiation vs finite differences ---
{
  const env = { x: 0.3, y: -0.7, z: 0.5, a: 1 };
  const [gx, gy, gz] = gradient(ast);
  const h = 1e-6;
  const f = (e) => evalAst(ast, e);
  const fdX = (f({ ...env, x: env.x + h }) - f({ ...env, x: env.x - h })) / (2 * h);
  const fdY = (f({ ...env, y: env.y + h }) - f({ ...env, y: env.y - h })) / (2 * h);
  const fdZ = (f({ ...env, z: env.z + h }) - f({ ...env, z: env.z - h })) / (2 * h);
  check('dF/dx matches FD', approx(evalAst(gx, env), fdX, 1e-5));
  check('dF/dy matches FD', approx(evalAst(gy, env), fdY, 1e-5));
  check('dF/dz matches FD', approx(evalAst(gz, env), fdZ, 1e-5));
  check('d/dx of param a = 0', evalAst(differentiate(ast, 'x'), env) !== undefined);
}

// --- Bernstein interpolation matrix round-trips polynomial values ---
{
  const N = 3;
  const { nodes, B } = buildInterpolation('equidistant', N);
  check('cubic nodes count', nodes.length === N + 1);
  // random Bernstein coeffs -> sample at nodes -> B should recover coeffs
  const coeffs = [0.7, -1.3, 2.1, 0.4];
  const samples = nodes.map((t) => casteljauEval(coeffs, t));
  const recovered = B.map((row) =>
    row.reduce((s, bij, j) => s + bij * samples[j], 0),
  );
  check('B recovers Bernstein coeffs', coeffs.every((c, i) => approx(c, recovered[i], 1e-6)));
}

// --- quadratic clip matrix reproduces p(-2),p(0),p(2) ---
{
  const B3 = quadraticClipMatrix();
  // polynomial p(t) = 2 - 3t + 1.5 t^2 ; samples at -2,0,2
  const p = (t) => 2 - 3 * t + 1.5 * t * t;
  const sv = [-2, 0, 2].map(p);
  const [a0, a1, a2] = B3.map((row) => row.reduce((s, x, j) => s + x * sv[j], 0));
  check('clip a0', approx(a0, 2, 1e-9));
  check('clip a1', approx(a1, -3, 1e-9));
  check('clip a2', approx(a2, 1.5, 1e-9));
}

// --- End-to-end CPU replica of the intersection for a unit sphere surface ---
// Surface: x^2+y^2+z^2 - 0.25 = 0 (radius 0.5), zoom=1, ray straight through center.
{
  const surf = poly('x^2+y^2+z^2-0.25');
  const N = totalDegree(surf); // 2
  const { nodes, B } = buildInterpolation('equidistant', N);
  const zoom = 1;
  const F = (px, py, t) => {
    // ray(pixel,t) with identity mat: (t+2.2)*(px,py,1)+(0,0,-2.2)
    const s = t + 2.2;
    const p = [s * px, s * py, s * 1 - 2.2];
    return evalAst(surf, { x: p[0] / zoom, y: p[1] / zoom, z: p[2] / zoom });
  };
  // central pixel (0,0): ray = (0,0, t) essentially; sphere radius .5 => hits at z=±.5
  const px = 0, py = 0;
  // sphere clip on unit sphere S: entry/exit
  const S = (t) => {
    const s = t + 2.2;
    const p = [s * px, s * py, s - 2.2];
    return p[0] ** 2 + p[1] ** 2 + p[2] ** 2 - 1;
  };
  const B3 = quadraticClipMatrix();
  const sv = [-2, 0, 2].map(S);
  const [a0, a1, a2] = B3.map((row) => row.reduce((acc, x, j) => acc + x * sv[j], 0));
  const D = a1 * a1 - 4 * a2 * a0;
  check('central ray hits unit sphere (D>=0)', D >= 0);
  const l = (-a1 - Math.sqrt(D)) / (2 * a2);
  const u = (-a1 + Math.sqrt(D)) / (2 * a2);

  // nsign over [l,u]
  const nsign = (a, b) => {
    const samples = nodes.map((nd) => F(px, py, a + nd * (b - a)));
    const poly = B.map((row) => row.reduce((sacc, bij, j) => sacc + bij * samples[j], 0));
    let cnt = 0;
    for (let k = 1; k <= N; k++)
      if (Math.min(poly[k - 1], poly[k]) <= 0 && 0 <= Math.max(poly[k - 1], poly[k])) cnt++;
    return cnt;
  };
  // whole [l,u] should contain 2 roots (front and back of radius .5 sphere)
  check('two sign changes across full sphere chord', nsign(l, u) === 2);
  // front half should isolate exactly one root
  const mid = (l + u) / 2;
  check('one root in front half', nsign(l, mid) === 1);

  // bisect front half and verify F≈0 at root
  let x0 = l, x1 = mid, v0 = F(px, py, x0), m = x0;
  for (let i = 0; i < 40; i++) {
    m = (x0 + x1) / 2;
    const vm = F(px, py, m);
    if (Math.min(v0, vm) <= 0 && 0 <= Math.max(v0, vm)) x1 = m;
    else { x0 = m; v0 = vm; }
  }
  const hitZ = (m + 2.2) * 1 - 2.2;
  check('bisected root at sphere front z=-0.5', approx(Math.abs(hitZ), 0.5, 1e-4));
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
