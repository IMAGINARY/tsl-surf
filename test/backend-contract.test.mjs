/**
 * Contract test for the Three.js backend internals `RendererBase` reaches
 * through structural casts (the `WebGPURenderer`'s `Backend` base type does
 * not declare them):
 *
 *   - `isWebGPUBackend` / `isWebGLBackend` — `RendererBase.getRendererType`
 *     discriminates the active backend with these flags.
 *   - `device` / `gl` — `RendererBase.#maxTextureDimension` probes these for
 *     the GPU texture limit.
 *
 * Three does not type-promise any of them, so a rename or removal in a
 * dependency bump would silently break the casts. Asserting the flag/property
 * names on freshly constructed backends fails fast when that happens. The
 * constructors are pure (no GPU/DOM access), so this runs in plain Node.
 *
 * Usage: node test/backend-contract.test.mjs   (part of `npm test`)
 */
import { WebGPUBackend, WebGLBackend } from "three/webgpu";

let failed = 0;
function check(name, cond) {
  if (!cond) {
    console.error("FAIL:", name);
    failed++;
  } else {
    console.log("ok  :", name);
  }
}

const gpu = new WebGPUBackend({});
const gl = new WebGLBackend({});

// getRendererType() dispatches on these flags.
check("WebGPUBackend.isWebGPUBackend === true", gpu.isWebGPUBackend === true);
check("WebGLBackend.isWebGLBackend === true", gl.isWebGLBackend === true);
check("WebGPUBackend is not flagged as WebGL", gl.isWebGPUBackend !== true);
check("WebGLBackend is not flagged as WebGPU", gpu.isWebGLBackend !== true);

// #maxTextureDimension() probes `backend.device` (WebGPU) / `backend.gl` (WebGL2).
check("WebGPUBackend exposes `device`", "device" in gpu);
check("WebGLBackend exposes `gl`", "gl" in gl);

console.log(
  failed === 0 ? "\nALL PASS (backend contract)" : `\n${failed} FAILED`,
);
process.exit(failed === 0 ? 0 : 1);
