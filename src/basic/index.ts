/**
 * Self-contained implicit-surface renderer with a minimal, three-free public
 * API: {@link BasicRenderer} does the rendering, {@link BasicUI} wraps it in a
 * DOM div. See `basic.html` / `src/basic-main.ts` for a usage example.
 */
export { BasicRenderer } from "./BasicRenderer";
export type { BasicRendererOptions } from "./BasicRenderer";
export { BasicUI } from "./BasicUI";
export { AAMode, ImageFormat } from "./types";
export type {
  CaptureOptions,
  Quaternion4,
  RGBA,
  SetEquationFailure,
  SetEquationResult,
  SetEquationSuccess,
} from "./types";
