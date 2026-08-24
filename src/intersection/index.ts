/**
 * The intersection finder: given a ray and a scalar field F, find every root
 * of F(ray(t)) = 0 inside the unit-sphere clip, in traversal order.
 *
 * Single implementation in `./tsl.ts`, emitting the search as unrolled TSL
 * nodes for the shader (degree-dependent loops unrolled in JS; only the DFS
 * is a runtime Loop). Tested on the GPU via `npm run test:gpu`.
 */

export interface RootFinderConfig {
  /** Interpolation degree N (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
  /** DFS step cap; defaults to min(degree * 8, 80). */
  maxSteps?: number;
}

/**
 * A root finder over TSL value space: V = Node<"vec3">, S = TSL float node,
 * B = Node<"bool">.
 */
export interface RootFinder<V, S, B> {
  /**
   * Search F(ray(·)) on the sphere-clipped interval. F receives points in ray
   * space (the caller applies its own zoom/parameter binding). `backToFront`
   * selects translucent (all roots) vs opaque (first root) traversal; it is
   * typically a runtime bool node derived from the alpha uniform.
   * `onHit` fires once per accepted root, in traversal order, with the
   * bisected t and the hit point ray(t).
   */
  find(
    ray: (t: S) => V,
    F: (point: V) => S,
    opts: { backToFront: B },
    onHit: (t: S, point: V) => void,
  ): void;
}
