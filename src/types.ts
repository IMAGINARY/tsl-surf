/**
 * Shared renderer vocabulary: anti-aliasing modes, capture options and the
 * SSAAPassNode sample-level bounds. Three-free — safe for the public
 * `src/basic` API to re-export.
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

/** Image formats accepted by `capture`. */
export enum ImageFormat {
  png = "image/png",
  webp = "image/webp",
}

/** Initial interactive SSAA sample level; 2^level samples per frame. */
export const SSAA_SAMPLE_LEVEL_DEFAULT = 2;
/** SSAA sample level used when a capture requests SSAA without a level. */
export const SSAA_SAMPLE_LEVEL_CAPTURE = 4;
/**
 * three's SSAAPassNode has no 64-offset jitter table — sampleLevel clamps to 5
 * (32 samples, see its `_JitterVectors[min(sampleLevel, 5)]`). The UI slider
 * range must respect this.
 */
export const SSAA_SAMPLE_LEVEL_MAX = 5;

/** Options for `RendererBase.capture`. */
export interface CaptureOptions {
  /** Output width in pixels; defaults to the current viewport width. */
  width?: number;
  /** Output height in pixels; defaults to the current viewport height. */
  height?: number;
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
