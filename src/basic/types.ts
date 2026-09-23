import type { ErrorCode } from "../expression/errors";

/**
 * Public, three-free API types for {@link BasicRenderer}. Nothing here — in
 * signatures or return values — reveals that three.js is used internally.
 */

/** Anti-aliasing modes available for interactive rendering and capture. */
export enum AAMode {
  /** No anti-aliasing: raw pass-through. */
  off = "off",
  /** Fast approximate anti-aliasing (default interactive mode). */
  fxaa = "fxaa",
  /** Supersampling; `level` selects 2^level samples per pixel. */
  ssaa = "ssaa",
}

/** Image formats accepted by `captureImage`. */
export enum ImageFormat {
  png = "image/png",
  webp = "image/webp",
}

/** Straight RGBA color, components in [0, 1]. */
export type RGBA = [number, number, number, number];

/** Quaternion as `[x, y, z, w]`. */
export type Quaternion4 = [number, number, number, number];

/** Options for `captureImage`. */
export interface CaptureOptions {
  /**
   * Anti-aliasing for this capture. `ssaa` honors `level` (2^level samples,
   * clamped to the renderer's maximum); the other modes ignore it. Defaults
   * to `{ type: AAMode.fxaa }`.
   */
  antiAliasing?: { type: AAMode; level?: number };
  /**
   * Output format. `quality` (0–1) applies to lossy formats (webp). Defaults
   * to `{ type: ImageFormat.png }`.
   */
  format?: { type: ImageFormat; quality?: number };
}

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
