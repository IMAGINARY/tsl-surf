/**
 * De Casteljau evaluation of a polynomial given in Bernstein form on [0, 1].
 *
 * `coeffs` are the Bernstein coefficients b_0 .. b_N with
 *   p(x) = Σ_i b_i · C(N, i) · x^i · (1 - x)^(N-i).
 */
export function casteljauEval(coeffs: number[], x: number): number {
  const N = coeffs.length - 1;
  const b = coeffs.slice();
  const alpha = 1 - x;
  const beta = x;
  for (let k = 0; k <= N; k++) {
    for (let idx = 0; idx < N - k; idx++) {
      b[idx] = alpha * b[idx] + beta * b[idx + 1];
    }
  }
  return b[0];
}

/** Value at `x` of the i-th Bernstein basis polynomial b_{i,N} (via de Casteljau). */
export function bernsteinBasisEval(i: number, N: number, x: number): number {
  const e = new Array<number>(N + 1).fill(0);
  e[i] = 1;
  return casteljauEval(e, x);
}
