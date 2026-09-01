import {
  chebyshevLobattoNodes,
  chebyshevNodes,
} from "../src/algorithm/interpolation.js";

function approxEqual(a, b, eps = 1e-12) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++)
    if (Math.abs(a[i] - b[i]) > eps) return false;
  return true;
}

// quick smoke tests
// degree 0
console.log("chebyshev-lobatto degree 0");
if (!approxEqual(chebyshevLobattoNodes(0), [0.5])) {
  console.error("FAIL: degree 0 must return [0.5]");
  process.exit(1);
}

// degree 1 -> endpoints [1, 0]
console.log("chebyshev-lobatto degree 1");
const d1 = chebyshevLobattoNodes(1);
if (
  d1.length !== 2 ||
  Math.abs(d1[0] - 1) > 1e-12 ||
  Math.abs(d1[1] - 0) > 1e-12
) {
  console.error("FAIL: degree 1 must return [1,0]", d1);
  process.exit(1);
}

// symmetry and bounds for several degrees
for (const N of [2, 3, 4, 8]) {
  console.log(`chebyshev-lobatto degree ${N}`);
  const arr = chebyshevLobattoNodes(N);
  if (arr.length !== N + 1) {
    console.error("FAIL: length mismatch", N, arr.length);
    process.exit(1);
  }
  // endpoints present
  if (
    Math.abs(arr[0] - 1) > 1e-12 ||
    Math.abs(arr[arr.length - 1] - 0) > 1e-12
  ) {
    console.error(
      "FAIL: endpoints not present",
      N,
      arr[0],
      arr[arr.length - 1],
    );
    process.exit(1);
  }
  // values in [0,1]
  for (const v of arr)
    if (v < -1e-12 || v > 1 + 1e-12) {
      console.error("FAIL: value outside [0,1]", N, v);
      process.exit(1);
    }
  // symmetry: arr[k] + arr[N-k] ~= 1
  for (let k = 0; k <= N; k++) {
    if (Math.abs(arr[k] + arr[N - k] - 1) > 1e-12) {
      console.error("FAIL: not symmetric around 0.5", N, k, arr[k], arr[N - k]);
      process.exit(1);
    }
  }
}

// sanity check non-endpoint chebyshev nodes length
console.log("chebyshev non-endpoint nodes degree 4");
const c = chebyshevNodes(4);
if (c.length !== 5) {
  console.error("FAIL: chebyshev nodes length", c.length);
  process.exit(1);
}

console.log("ok");
