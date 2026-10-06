// Shared GPU traverse-helper test-case definitions: pure data, no three
// imports. Used by the browser page (test/gpu/traverse-page.ts, runs the
// production gets()/next()/interval() on the GPU) and by the node-side runner
// (test/gpu/run.mjs, asserts the readback).
//
// Unlike cases.mjs (full intersector), these exercise the heap-index helpers
// and the interval math DIRECTLY across the full uint range — pinning the
// limits of the current implementation: exact level detection to depth 31
// (the old float loop saturated s at 2^15), the ctz-based DFS successor, and
// the integer-numerator / exact-reciprocal interval form (including the
// id = 2^32 - 1 boundary, where the old id+1 form wrapped).

/** s = 2^floor(log2(id)), the heap-index level. Mirrors gets(). */
function gets(id) {
  return 2 ** (31 - Math.clz32(id >>> 0));
}

/** Mirrors next(): strip trailing zeros of id+1, root successor 1 -> 0. */
function next(id) {
  const r = (id + 1) >>> 0;
  if (r === 0) return 0; // id+1 wrapped; unreachable in the DFS
  const ctz = 31 - Math.clz32((r & -r) >>> 0);
  const q = r >>> ctz;
  return q === 1 ? 0 : q;
}

/** Mirrors interval() on [l, u]: integer numerator, one exact reciprocal. */
function interval(l, u, id) {
  const s = gets(id);
  const step = (u - l) / s;
  const a = l + step * (id - s);
  return [a, a + step];
}

/** Interval endpoints are all evaluated on this fixed bracket. */
export const INTERVAL_L = -1;
export const INTERVAL_U = 1;

/**
 * Level boundaries: `2^k` (start) and `2^(k+1)-1` (end) must both report
 * `2^k`, for every k up to the uint depth cap (31). Exact expectation: the
 * result is a power of two, representable in f32, so the runner compares
 * exactly.
 */
export const GETS_CASES = [];
for (let k = 0; k <= 31; k++) {
  const s = 2 ** k;
  GETS_CASES.push({ name: `level ${k} start (id=${s})`, id: s, want: s });
  const end = k === 31 ? 2 ** 32 - 1 : 2 ** (k + 1) - 1;
  if (end !== s) {
    GETS_CASES.push({ name: `level ${k} end (id=${end})`, id: end, want: s });
  }
}

/**
 * Successor across a dense low-id sweep (all 32-bit patterns' low bits) plus
 * every level boundary; expectations are exact integers (uint readback).
 */
export const NEXT_CASES = [];
{
  const seen = new Set();
  const add = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    NEXT_CASES.push({ name: `id=${id}`, id, want: next(id) });
  };
  for (let id = 1; id <= 256; id++) add(id);
  for (let k = 1; k <= 31; k++) {
    const s = 2 ** k;
    add(s - 1);
    add(s);
    add(s + 1);
  }
}

/**
 * Interval endpoints across every level, including the exactness threshold
 * (s = 2^24), the level-31 collapse near the bracket ends, and the maximum
 * uint id. Expectations are f64; the runner compares with a tolerance well
 * above the correctly-rounded f32 error (~3e-8).
 */
export const INTERVAL_CASES = [];
{
  const l = INTERVAL_L;
  const u = INTERVAL_U;
  for (let k = 0; k <= 31; k++) {
    const s = 2 ** k;
    const end = k === 31 ? 2 ** 32 - 1 : 2 ** (k + 1) - 1;
    const ids = new Set([s, s + 1, end]);
    if (k >= 1) ids.add(s + 2 ** (k - 1));
    for (const id of ids) {
      const [wantA, wantB] = interval(l, u, id);
      INTERVAL_CASES.push({
        name: `level ${k} id=${id}`,
        id,
        wantA,
        wantB,
        tol: 1e-5,
      });
    }
  }
}
