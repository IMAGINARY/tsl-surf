import type { ErrorCode } from "../expression/errors";

/**
 * Public, three-free API types for {@link BasicRenderer}. Nothing here — in
 * signatures or return values — reveals that three.js is used internally.
 */

export { AAMode, ImageFormat } from "../types";
export type { CaptureOptions } from "../types";

/** Straight RGBA color, components in [0, 1]. */
export type RGBA = [number, number, number, number];

/** Quaternion as `[x, y, z, w]`. */
export type Quaternion4 = [number, number, number, number];

/** Successful `setSurfaceEquation` result. */
export interface SetEquationSuccess {
  ok: true;
  /** Names of the free parameters found in the expression, in evaluation order. */
  parameters: string[];
}

/** Failed `setSurfaceEquation` result — the parse error and its position. */
export interface SetEquationFailure {
  ok: false;
  /** Machine-readable error code (see `ErrorCode`). */
  code: ErrorCode;
  /** Human-readable message; when `pos` is present it carries a caret snippet. */
  message: string;
  /** Zero-based offset of the failure in the source string, if known. */
  pos?: number;
  /** The source string the error refers to, if known. */
  input?: string;
}

export type SetEquationResult = SetEquationSuccess | SetEquationFailure;
