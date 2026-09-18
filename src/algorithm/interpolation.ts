import { bernsteinBasisEval } from "./casteljau";

export enum NodeType {
  equidistant = "equidistant",
  chebyshev = "chebyshev",
  chebyshevLobatto = "chebyshev-lobatto",
}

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

const NODE_GENERATORS: Record<NodeType, (d: number) => number[]> = {
  [NodeType.equidistant]: equidistantNodes,
  [NodeType.chebyshev]: chebyshevNodes,
  [NodeType.chebyshevLobatto]: chebyshevLobattoNodes,
};

export function generateNodes(type: NodeType, degree: number): number[] {
  return NODE_GENERATORS[type](degree);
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
 * Build-time interpolation descriptor for one surface: the degree N, the N+1
 * interpolation nodes on [0,1], and the (N+1)×(N+1) Bernstein matrix B that
 * maps sampled values to Bernstein coefficients. `buildInterpolation` creates
 * all three together, so their sizes can never disagree (the shader-side
 * `bernsteinCoefficients` samples exactly these nodes and multiplies by this
 * B).
 */
export interface Interpolation {
  readonly degree: number;
  readonly nodeType: NodeType;
  readonly nodes: readonly number[];
  readonly B: readonly number[][];
}

/** Nodes + Bernstein matrix for `degree` in the given node family. */
export function buildInterpolation(
  degree: number,
  nodeType: NodeType,
): Interpolation {
  const nodes = generateNodes(nodeType, degree);
  const B = bernsteinInterpolationMatrix(nodes);
  return { degree, nodeType, nodes, B };
}
