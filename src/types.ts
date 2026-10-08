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

export function isAAMode(m: unknown): m is AAMode {
  // @ts-expect-error TS2345: Argument of type number is not assignable to parameter of type AAMode
  return Object.values(AAMode).includes(m);
}

/** Concrete GPU backend a `WebGPURenderer` resolved to after `init()`. */
export enum RendererType {
  /** WebGPU backend in use. */
  webgpu = "webgpu",
  /** WebGL2 backend in use (explicitly selected or automatic fallback). */
  webgl2 = "webgl2",
}

/**
 * Valid SSAA sample levels: 2^level samples per pixel. three's SSAAPassNode has
 * no jitter table beyond 5, so larger levels are meaningless.
 */
export const SSAALevels = [0, 1, 2, 3, 4, 5] as const;
export type SSAALevel = (typeof SSAALevels)[number];

export function isSSAALevel(l: unknown): l is SSAALevel {
  // @ts-expect-error TS2345: Argument of type number is not assignable to parameter of type 0 | 1 | 2 | 3 | 4 | 5
  return typeof l === "number" ? SSAALevels.includes(l) : false;
}

/** Initial interactive SSAA sample level; 2^level samples per frame. */
export const SSAA_SAMPLE_LEVEL_DEFAULT: SSAALevel = 2;
/** SSAA sample level used when a capture requests SSAA without a level. */
export const SSAA_SAMPLE_LEVEL_CAPTURE: SSAALevel = 4;

/**
 * Min level supported by three's SSAAPassNode (see its `_JitterVectors`).
 */
export const SSAA_SAMPLE_LEVEL_MIN: SSAALevel = Math.min(
  ...SSAALevels,
) as SSAALevel;

/**
 * Max level supported by three's SSAAPassNode (see its `_JitterVectors`).
 */
export const SSAA_SAMPLE_LEVEL_MAX: SSAALevel = Math.max(
  ...SSAALevels,
) as SSAALevel;

/** Clamp an arbitrary number to a valid {@link SSAALevel}. */
export function toSSAALevel(value: number): SSAALevel {
  const level = Math.min(
    SSAA_SAMPLE_LEVEL_MAX,
    Math.max(SSAA_SAMPLE_LEVEL_MIN, Math.round(value)),
  );
  return level as SSAALevel;
}

/**
 * Anti-aliasing selection. `ssaa` carries the sample level; the other modes
 * ignore it.
 */
export type AAOptions =
  | { mode: AAMode.off }
  | { mode: AAMode.fxaa }
  | { mode: AAMode.ssaa; level: SSAALevel };

/** Image formats accepted by `capture`. */
export enum ImageFormat {
  png = "image/png",
  webp = "image/webp",
  jpeg = "image/jpeg",
  avif = "image/avif",
}

export function isImageFormat(value: unknown): value is ImageFormat {
  return (
    // @ts-expect-error TS2345: Argument of type string is not assignable to parameter of type ImageFormat
    typeof value === "string" && Object.values(ImageFormat).includes(value)
  );
}

export type ImageFormatOptions =
  | { type: ImageFormat.png }
  | {
      type: ImageFormat.webp | ImageFormat.jpeg | ImageFormat.avif;
      quality: number;
    };

/** Candidate formats in preference order; the first is the default. */
const IMAGE_FORMAT_CANDIDATES = [
  ImageFormat.png,
  ImageFormat.webp,
  ImageFormat.jpeg,
  ImageFormat.avif,
] as const;

/** Lossless (png) carries no `quality`; every other type is lossy. */
export function toImageFormatOptions(
  type: ImageFormat,
  quality = 0.92,
): ImageFormatOptions {
  return type === ImageFormat.png ? { type } : { type, quality };
}

/**
 * Image formats the current browser can encode, in preference order. One 1×1
 * canvas probes every candidate; an unsupported `type` makes `toDataURL` fall
 * back to PNG (or throw), so it is filtered out. PNG is universally supported,
 * so the result is never empty. Call once at startup.
 */
export function supportedImageFormats(): ImageFormat[] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  return IMAGE_FORMAT_CANDIDATES.filter((type) => {
    try {
      return canvas.toDataURL(type).startsWith(`data:${type}`);
    } catch {
      return false;
    }
  });
}

/**
 * Options for `RendererBase.capture`. Every field is required: the caller
 * specifies the output dimensions, anti-aliasing and format explicitly.
 */
export interface CaptureOptions {
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /**
   * Anti-aliasing for this capture. `ssaa` honors its `level` (2^level
   * samples); the other modes ignore it.
   */
  antiAliasing: AAOptions;
  /**
   * Output format. `quality` (0–1) applies to the lossy `webp` variant; `png`
   * is lossless and carries no quality.
   */
  format: ImageFormatOptions;
}

/**
 * Result of `RendererBase.capture`. `ok` discriminates success (the encoded
 * image blob) from failure, where `error.type` discriminates the failure.
 */
export type CaptureResult =
  { ok: true; image: Blob } | { ok: false; error: CaptureFailure };

/** Why a capture failed; `type` discriminates for the caller. */
export type CaptureFailure =
  | { type: "texture-limit"; maxTextureDimension: number; error: Error }
  | { type: "encode-failed"; error: Error }
  | { type: "restore-failed"; error: Error };

/** Narrow an unknown value to a {@link CaptureFailure}. */
export function isCaptureFailure(value: unknown): value is CaptureFailure {
  if (typeof value !== "object" || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "texture-limit" ||
    type === "encode-failed" ||
    type === "restore-failed"
  );
}

/** Short, user-facing text for a {@link CaptureFailure}. */
export function captureFailureMessage(failure: CaptureFailure): string {
  switch (failure.type) {
    case "texture-limit":
      return `the requested size exceeds the GPU limit of ${failure.maxTextureDimension}px; use a smaller size`;
    case "encode-failed":
      return "the browser could not encode the image; try a smaller size and/or a different image format";
    case "restore-failed":
      return "the capture failed and the view could not be restored; try a smaller size";
  }
}
