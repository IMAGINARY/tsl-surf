import { bernsteinBasisEval } from "./casteljau";

export type NodeType = "equidistant" | "chebyshev" | "chebyshev-lobatto";

/** Equidistant interpolation nodes on [0, 1] (reference default). */
export function equidistantNodes(degree: number): number[] {
  if (degree === 0) return [0.5];
  return Array.from({ length: degree + 1 }, (_, i) => i / degree);
}

/** Chebyshev nodes mapped to [0, 1]. Ported from polynomial-interpolation.ts. */
export function chebyshevNodes(degree: number): number[] {
  const n = degree + 1;
  return Array.from({ length: n }, (_, i) => {
    const k = i + 1;
    const c = Math.cos(((2 * k - 1) / (2 * n)) * Math.PI); // in [-1, 1]
    return (c + 1) / 2;
  });
}

/**
 * Chebyshev--Lobatto nodes mapped to [0, 1]. Include endpoints.
 * Uses k = 0..N: x_k = cos(pi * k / N) mapped from [-1,1] -> [0,1].
 */
export function chebyshevLobattoNodes(degree: number): number[] {
  if (degree === 0) return [0.5];
  const N = degree;
  return Array.from({ length: N + 1 }, (_, k) => {
    const c = Math.cos((Math.PI * k) / N); // in [-1, 1]
    return (c + 1) / 2;
  });
}

export function generateNodes(type: NodeType, degree: number): number[] {
  let gen: (d: number) => number[];
  if (type === "chebyshev") gen = chebyshevNodes;
  else if (type === "chebyshev-lobatto") gen = chebyshevLobattoNodes;
  else gen = equidistantNodes;
  return gen(degree).map((v) => Math.min(1, Math.max(0, v)));
}

/** Square-matrix inverse via Gauss–Jordan elimination with partial pivoting. */
export function invert(matrix: number[][]): number[][] {
  const n = matrix.length;
  // Augment [A | I].
  const a = matrix.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);

  for (let col = 0; col < n; col++) {
    // Partial pivot.
    let pivot = col;
    for (let r = col + 1; r < n; r++)
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-12)
      throw new Error("Interpolation matrix is singular.");
    if (pivot !== col) [a[col], a[pivot]] = [a[pivot], a[col]];

    const inv = 1 / a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] *= inv;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }

  return a.map((row) => row.slice(n));
}

/** Multiply matrix (rows × cols) by column vector. */
export function matVec(m: number[][], v: number[]): number[] {
  return m.map((row) => row.reduce((s, x, j) => s + x * v[j], 0));
}

/**
 * Interpolation matrix `B` mapping sampled values [p(li_0), …, p(li_N)] to the
 * Bernstein coefficients of the degree-N polynomial through those nodes.
 * B = A⁻¹ where A_{node, i} = b_{i,N}(node).
 */
export function bernsteinInterpolationMatrix(nodes: number[]): number[][] {
  const N = nodes.length - 1;
  const A = nodes.map((node) =>
    Array.from({ length: N + 1 }, (_, i) => bernsteinBasisEval(i, N, node)),
  );
  return invert(A);
}

/**
 * Matrix `B3` mapping [p(-2), p(0), p(2)] to monomial coefficients [a0, a1, a2]
 * of the interpolating quadratic. Used for the sphere-clip discriminant.
 */
export function quadraticClipMatrix(): number[][] {
  const cs = [-2, 0, 2];
  const M = cs.map((c) => [c ** 0, c ** 1, c ** 2]);
  return invert(M);
}

export interface InterpolationData {
  degree: number;
  nodes: number[]; // li, length degree + 1
  B: number[][]; // (degree+1) × (degree+1)
}

export function buildInterpolation(
  type: NodeType,
  degree: number,
): InterpolationData {
  const nodes = generateNodes(type, degree);
  const B = bernsteinInterpolationMatrix(nodes);
  return { degree: nodes.length - 1, nodes, B };
}
