import type { PolyNode } from './ast';

/**
 * Total polynomial degree in the spatial variables x, y, z.
 * Parameters and numeric constants have degree 0.
 *
 * This equals the degree of F(ray(pixel, ·)) in the ray parameter t, which
 * drives the number of interpolation nodes used by the intersection algorithm.
 */
export function totalDegree(node: PolyNode): number {
  switch (node.kind) {
    case 'num':
    case 'param':
      return 0;
    case 'var':
      return 1;
    case 'neg':
      return totalDegree(node.arg);
    case 'add':
    case 'sub':
      return Math.max(totalDegree(node.a), totalDegree(node.b));
    case 'mul':
      return totalDegree(node.a) + totalDegree(node.b);
    case 'div':
      // Denominator is guaranteed free of x/y/z by the parser, so it is degree 0.
      return totalDegree(node.a);
    case 'pow':
      return totalDegree(node.base) * node.exp;
    case 'func':
      // Argument is guaranteed free of x/y/z by the parser, so degree 0.
      return 0;
  }
}
