/**
 * Self-contained implicit-surface renderer with a small public API:
 * {@link BasicRenderer} does the rendering, {@link BasicUI} wraps it in a DOM
 * div. See `basic.html` / `src/basic-main.ts` for a usage example.
 *
 * The API exposes three.js `Color` and `Quaternion` values directly (hiding
 * them behind wrapper types proved more awkward than useful). Treat both as
 * opaque: build colors from CSS strings with `cssToColor` and read them back
 * with `colorToCss`, so callers need not touch the three.js color API.
 */
export { BasicRenderer, ZOOM_MAX, ZOOM_MIN } from "./basic-renderer";
export type {
  BasicRendererEvents,
  BasicRendererOptions,
} from "./basic-renderer";
export { BasicUI } from "./basic-ui";
export type {
  EquationValidationResult,
  EquationValidationSuccess,
  SetEquationFailure,
  SetEquationResult,
  SetEquationSuccess,
} from "./basic-renderer";
export type { ValidatedSurfaceEquation } from "./build";
export { isValidatedSurfaceEquation } from "./build";
export { cssToColor, colorToCss } from "./utils";
