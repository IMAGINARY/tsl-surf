import { abs, float, sign } from "three/tsl";
import type { TSLNode } from "../../expression/compile-tsl";

/**
 * Number of sign changes of a coefficient sequence, as a TSL node:
 * |sign(a) − sign(b)| / 2 per consecutive pair, so a zero coefficient counts
 * as half a change on each side. Build-time unrolled over the sequence into
 * straight-line TSL (AGENTS.md invariant 1); no control flow.
 */
export function countSignChanges(poly: TSLNode[]): TSLNode {
  let cnt: TSLNode = float(0.0);
  for (let k = 1; k < poly.length; k++) {
    cnt = cnt.add(abs(sign(poly[k]).sub(sign(poly[k - 1]))).mul(0.5));
  }
  return cnt;
}
