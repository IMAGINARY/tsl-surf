/**
 * The intersection finder: given a ray and a scalar field F, find every root
 * of F(ray(t)) = 0 inside the unit-sphere clip, in traversal order.
 *
 * Two adapters share this interface:
 * - `./tsl.ts` emits the search as unrolled TSL nodes for the fragment shader
 *   (degree-dependent loops unrolled in JS; only the DFS is a runtime Loop).
 * - `./cpu.ts` runs the same algorithm in plain JS for `npm test`.
 *
 * Both must agree numerically root-for-root: identical Bernstein sign-count
 * rule, identical bisection step count, identical heap-index DFS traversal.
 */

/** Minimal 3-vector operations the finder needs from its host number space. */
export interface Vec3Ops<V> {
  add(a: V, b: V): V;
  sub(a: V, b: V): V;
  scale(s: number, v: V): V;
  dot(a: V, b: V): number;
}

/** A point on the ray, in ray space. */
export type Vec3 = [number, number, number];

export interface RootFinderConfig<V> {
  /** Interpolation degree N (exact for polynomials, fallback otherwise). */
  degree: number;
  /** Interpolation nodes li on [0,1], length degree + 1. */
  nodes: number[];
  /** Bernstein interpolation matrix, (degree+1) × (degree+1). */
  B: number[][];
  /** Monomial coefficients of the quadratic clip through p(-2), p(0), p(2). */
  B3: number[][];
  vec3: Vec3Ops<V>;
  /** DFS step cap; defaults to min(degree * 8, 80). */
  maxSteps?: number;
}

/**
 * A root finder over a host value space `V`:
 * - TSL adapter: V = Node<"vec3">, S = TSL scalar node.
 * - CPU adapter: V = [number,number,number], S = number.
 */
/**
 * A root finder over a host value space:
 * - TSL adapter: V = Node<"vec3">, S = TSL float node, B = Node<"bool">.
 * - CPU adapter: V = [number,number,number], S = number, B = boolean.
 */
export interface RootFinder<V, S, B> {
  /**
   * Search F(ray(·)) on the sphere-clipped interval. F receives points in ray
   * space (the caller applies its own zoom/parameter binding). `backToFront`
   * selects translucent (all roots) vs opaque (first root) traversal; on the
   * TSL side it is typically a runtime bool node derived from the alpha
   * uniform, on CPU a plain boolean.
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

/** s = 2^floor(log2(id)): heap-index level of a 1-based binary-heap node. */
export function heapLevel(id: number): number {
  let s = 1;
  while (s * 2 <= id) s *= 2;
  return s;
}

/** Next node id in a depth-first pre-order walk of the implicit binary heap. */
export function heapNext(id: number): number {
  let r = id + 1;
  while (r % 2 === 0) r = Math.floor(r / 2);
  return r === 1 ? 0 : r;
}
