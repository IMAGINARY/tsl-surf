import { Color } from "three";

/**
 * Parse a CSS color string (e.g. `"#b37a75"`, `"red"`) into a linear
 * working-space three.js `Color`. Use this so callers never touch three's
 * color API directly.
 */
export function cssToColor(color: string): Color {
  return new Color(color);
}

/** Serialize a `Color` back to a `#rrggbb` CSS string. */
export function colorToCss(color: Color): string {
  return `#${color.getHexString()}`;
}
