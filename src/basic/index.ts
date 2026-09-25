/**
 * Self-contained implicit-surface renderer with a minimal, three-free public
 * API: {@link BasicRenderer} does the rendering, {@link BasicUI} wraps it in a
 * DOM div. See `basic.html` / `src/basic-main.ts` for a usage example.
 */
export { BasicRenderer } from "./basic-renderer";
export type { BasicRendererOptions } from "./basic-renderer";
export { BasicUI } from "./basic-ui";
export { AAMode, ImageFormat } from "./types";
export type {
  CaptureOptions,
  Quaternion4,
  RGBA,
  SetEquationFailure,
  SetEquationResult,
  SetEquationSuccess,
} from "./types";
