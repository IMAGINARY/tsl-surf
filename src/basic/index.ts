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
export { BasicRenderer, SCALE_MAX, SCALE_MIN } from "./basic-renderer";
export type {
  BasicRendererEvents,
  BasicRendererOptions,
  DeepReadonly,
  ShaderCode,
  StateImportResult,
  StateValidationFailure,
  StateValidationResult,
  ValidatedBasicRendererState,
  ValidatedBasicRendererStateV1,
} from "./basic-renderer";
export { BASIC_STATE_VERSION, validateBasicStateShape } from "./serialize";
export type {
  BasicRendererState,
  BasicRendererStateV1,
  BasicRendererStateV1Partial,
  BasicRendererStateVersion,
  StateSchemaFailure,
  StateShapeResult,
} from "./serialize";
export { parseJsurf, jsurfToState, jsurfToWireState } from "./jsurf";
export type {
  JsurfConversionResult,
  JsurfIssue,
  JsurfStateResult,
} from "./jsurf";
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
export { RendererType } from "../types";
export type { CaptureFailure, CaptureResult } from "../types";
export { isCaptureFailure, captureFailureMessage } from "../types";
