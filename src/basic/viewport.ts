/**
 * Pure geometry for insetting a renderer's projection by a CSS padding box.
 *
 * Given the viewport size in CSS pixels and the four padding widths, this
 * computes the arguments for `PerspectiveCamera`/`OrthographicCamera`
 * `setViewOffset` such that the image that would fill the whole viewport is
 * scaled into the inner rectangle and centred there. The shader and camera
 * setup stay untouched; only the projection's NDC mapping is rewritten.
 */

/** Padding widths in CSS pixels. */
export interface Padding {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Arguments for `camera.setViewOffset(...)`. */
export interface ViewOffsetParams {
  fullWidth: number;
  fullHeight: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

/** Zero or negative (invalid) widths contribute no padding. */
function clampPadding(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Compute the view-offset that insets the projection by `padding`. Returns
 * `null` when there is nothing to inset (degenerate viewport or all-zero
 * padding), which callers translate to `clearViewOffset()`.
 *
 * The clip sphere always projects to a circle of diameter `min(width, height)`
 * CSS pixels (both perspective and orthographic, which each fit it so it
 * touches the tight axis). To keep that circle round, the inset must be a
 * **uniform** scale: `s = min(innerW, innerH) / min(width, height)`, i.e. the
 * largest circle that fits the inner rectangle. Scaling x and y independently
 * would stretch the surface into an ellipse at non-square aspects.
 *
 * NDC transform applied to the whole-viewport image:
 *   x' = s·x + tx,  y' = s·y + ty
 * with `s = min(innerW, innerH) / min(width, height)`,
 * `tx = (left − right) / width`, `ty = (bottom − top) / height`. The circle is
 * centred in the inner rectangle and touches its tighter axis, so the gap is
 * exactly the requested padding there and at least the padding elsewhere.
 */
export function paddingViewOffset(
  width: number,
  height: number,
  padding: Padding,
): ViewOffsetParams | null {
  if (!(width > 0) || !(height > 0)) return null;

  const left = clampPadding(padding.left);
  const right = clampPadding(padding.right);
  const top = clampPadding(padding.top);
  const bottom = clampPadding(padding.bottom);
  if (left === 0 && right === 0 && top === 0 && bottom === 0) return null;

  // Keep at least one pixel so the frustum never collapses.
  const innerWidth = Math.max(1, width - left - right);
  const innerHeight = Math.max(1, height - top - bottom);

  const s = Math.min(innerWidth, innerHeight) / Math.min(width, height);
  const tx = (left - right) / width;
  const ty = (bottom - top) / height;

  return {
    fullWidth: width,
    fullHeight: height,
    offsetX: (width * (s - 1 - tx)) / (2 * s),
    offsetY: (height * (s - 1 + ty)) / (2 * s),
    width: width / s,
    height: height / s,
  };
}
