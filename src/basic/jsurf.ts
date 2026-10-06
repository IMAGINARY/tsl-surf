/**
 * Convert jSurfer `.jsurf` documents into {@link ValidatedBasicRendererState}
 * values for {@link BasicRenderer.setState}. The document format is defined by
 * jsurf's `util/FileFormat.java` (a Java `.properties` file); this module is the
 * inverse of jsurf's `AlgebraicSurfaceRenderer`/`Camera`/`Material`/`LightSource`
 * property loading, restricted to what the basic renderer can represent.
 *
 * ## Supported subset
 *
 * Imported: `surface_equation`, `surface_parameter_*`, front/back material
 * colors, `background_color`, camera type + `camera_fov_y`, the object rotation
 * (from `rotation_matrix` and/or `transform_matrix`) and the zoom (from
 * `scale_factor` and/or `surface_transform_matrix`). Everything the renderer
 * exposes is set, so the emitted document is a complete v1 wire state.
 *
 * Not imported (the renderer has no counterpart, or a fixed one):
 *
 * - **Lights.** The renderer owns a fixed 3-light rig plus one ambient fill; a
 *   file whose enabled lights diverge from that rig imports with a warning.
 * - **Material intensities/shininess.** `JsurfPhongBackend` (`rt/shading/
 *   jsurf-phong.ts`) owns fixed ambient/diffuse/specular/shininess values; a
 *   file whose material diverges imports with a warning.
 * - **Camera pose/height** (`camera_transform`, `camera_height`). The renderer
 *   auto-fits and uses `TrackballControls`; these are ignored silently.
 * - **`surface_transform_matrix` translation / non-uniform scale.** A uniform
 *   scale is folded into the zoom; translation or a non-uniform scale is an
 *   error.
 *
 * ## Mapping assumptions
 *
 * 1. **Rotation.** jsurf's `transform` maps camera space to clipping space, so
 *    the displayed object-to-camera rotation is its inverse. The renderer's
 *    `rotation` is the object-to-world quaternion, hence the **inverse
 *    (transpose)** of the combined jsurf rotation.
 * 2. **Zoom.** jsurf scales surface space by `10^scale_factor`; the renderer
 *    evaluates `f(point / scale)`, so `scale = 1 / (surfaceScale · 10^scale_factor)`
 *    (jsurf's default `scale_factor` is 0 → scale 1).
 * 3. **Colors** are jsurf's raw (un-gamma-corrected) 0–1 floats mapped
 *    byte-for-byte to canonical-sRGB `#rrggbb`. This matches the existing
 *    `JsurfPhongBackend`, which shades in jsurf's raw display space.
 * 4. **Opaque defaults.** jsurf has no transparency and fills the frame with
 *    `background_color`, so `opacity` and `backgroundOpacity` are 1.
 * 5. **Missing properties** fall back to jsurf's Java object defaults
 *    (identity rotation, orthographic camera, scale 1, material
 *    `0.5 0.5 0.5` / `ambient 0.1`, `diffuse 0.23232`, `specular 0.9`,
 *    `shininess 1`, white background). Equation parameters that the file does
 *    not assign fall back to the app convention (`defaultParameterValue`).
 * 6. **Old-format specular typo.** Some files spell the key
 *    `front_material_specular_iIntensity` (capital `I`), which jsurf itself
 *    ignores. Both spellings are read here so the fixed backend specular (0.5)
 *    matches the value the file's author intended.
 * 7. **Expression dialect.** tsl-surf's language is a superset of jsurf's, so
 *    every jsurf equation parses; the only divergence is `base^non-integer`
 *    (TSL `pow` is undefined for a negative base, exactly like jsurf's
 *    `Math.pow`).
 *
 * ## Reporting
 *
 * Failures that make the file unrepresentable (missing/malformed equation, an
 * equation that does not parse, a non-identity translation or non-uniform
 * `surface_transform_matrix`, a malformed/reflected rotation) are **errors**
 * and abort the conversion. Divergences that are representable but approximate
 * (lights, material intensities, clamped zoom, dropped keys) are returned as
 * **warnings**; the conversion still succeeds with a best-effort state.
 */
import { analyzeSurface } from "./build";
import { ErrorCode, ParseError } from "../expression/errors";
import { BasicRenderer, SCALE_MAX, SCALE_MIN } from "./basic-renderer";
import type {
  StateValidationFailure,
  ValidatedBasicRendererState,
} from "./basic-renderer";
import type { BasicRendererStateV1Partial } from "./serialize";

/** A single diagnostic raised while converting a `.jsurf` document. */
export interface JsurfIssue {
  severity: "error" | "warning";
  /** Property or feature the issue refers to, e.g. `"light_status_3"`. */
  where: string;
  /** Human-readable explanation. */
  message: string;
  /** Parse-error fields, present when the equation failed to parse. */
  code?: ErrorCode;
  pos?: number;
  end?: number;
  input?: string;
}

/** Result of {@link jsurfToWireState}: a v1 wire state plus warnings. */
export type JsurfConversionResult =
  | { ok: true; state: BasicRendererStateV1Partial; warnings: JsurfIssue[] }
  | { ok: false; errors: JsurfIssue[]; warnings: JsurfIssue[] };

/** Result of {@link jsurfToState}: a validated state ready for `setState`. */
export type JsurfStateResult =
  | { ok: true; state: ValidatedBasicRendererState; warnings: JsurfIssue[] }
  | {
      ok: false;
      reason: StateValidationFailure["reason"] | "jsurf" | "equation";
      message: string;
      code?: ErrorCode;
      pos?: number;
      end?: number;
      input?: string;
      warnings: JsurfIssue[];
    };

/**
 * Fixed jsurf Phong shading values the renderer uses (see
 * `rt/shading/jsurf-phong.ts` and `basic-renderer.ts` `JSURF_AMBIENT_INTENSITY`).
 * A file that diverges imports with a warning.
 */
const BACKEND_MATERIAL = {
  ambient: 0.4,
  diffuse: 0.8,
  specular: 0.5,
  shininess: 30,
} as const;

/** jsurf `Material` constructor defaults, used when a key is absent. */
const JSURF_MATERIAL_DEFAULTS = {
  ambient: 0.1,
  diffuse: 0.23232,
  specular: 0.9,
  shininess: 1,
} as const;

/**
 * The renderer's fixed light rig, matched against the lights a file enables
 * (`position`, white `color`, `intensity`, index 0–2 on, 3–7 off). This is the
 * rig the shipped jsurf examples use. A diverging file imports with a warning.
 */
const CANONICAL_LIGHTS: {
  position: [number, number, number];
  intensity: number;
}[] = [
  { position: [-100, 100, 100], intensity: 0.5 },
  { position: [100, 100, 100], intensity: 0.7 },
  { position: [0, -100, 100], intensity: 0.3 },
];

/** Tolerance for matrix orthonormality and light/material comparisons. */
const APPROX = 1e-4;

// --- Java properties parsing ------------------------------------------------

/** Drop a single backslash-escape sequence (`\n`, `\uXXXX`, `\=`, …). */
function unescapeProperty(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const next = value[++i];
    if (next === undefined) {
      out += "\\";
      break;
    }
    if (next === "u") {
      const hex = value.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        out += "u";
      }
    } else if (next === "t") out += "\t";
    else if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "f") out += "\f";
    else out += next;
  }
  return out;
}

function countTrailingBackslashes(line: string): number {
  let n = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === "\\"; i--) n++;
  return n;
}

/**
 * Parse a `.jsurf` (Java `.properties`) document into a key→value record.
 * Supports `#`/`!` comment lines, `=`/`:`/whitespace separators, `\` line
 * continuations and the standard escape sequences. Duplicate keys keep the last
 * value, matching `java.util.Properties.load`.
 */
export function parseJsurf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const physical = text.split(/\r\n|\r|\n/);
  let i = 0;
  while (i < physical.length) {
    let line = physical[i++].replace(/^[ \t\f]+/, "");
    if (line === "" || line[0] === "#" || line[0] === "!") continue;

    let logical = line;
    while (countTrailingBackslashes(logical) % 2 === 1) {
      logical = logical.slice(0, -1);
      if (i >= physical.length) break;
      logical += physical[i++].replace(/^[ \t\f]+/, "");
    }

    let keyEnd = -1;
    for (let j = 0; j < logical.length; j++) {
      const c = logical[j];
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === "=" || c === ":" || c === " " || c === "\t" || c === "\f") {
        keyEnd = j;
        break;
      }
    }

    let key: string;
    let value: string;
    if (keyEnd < 0) {
      key = unescapeProperty(logical);
      value = "";
    } else {
      key = unescapeProperty(logical.slice(0, keyEnd));
      let j = keyEnd;
      while (j < logical.length && /[ \t\f]/.test(logical[j])) j++;
      if (logical[j] === "=" || logical[j] === ":") j++;
      while (j < logical.length && /[ \t\f]/.test(logical[j])) j++;
      value = unescapeProperty(logical.slice(j));
    }
    if (key !== "") out[key] = value;
  }
  return out;
}

// --- primitive parsers ------------------------------------------------------

function parseFinite(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseVec3(value: string): [number, number, number] | null {
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n)))
    return null;
  return [parts[0], parts[1], parts[2]];
}

function parseMatrix4(value: string): number[] | null {
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length !== 16 || parts.some((n) => !Number.isFinite(n)))
    return null;
  return parts;
}

function multiply3(a: number[], b: number[]): number[] {
  const out = new Array<number>(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a[i * 3 + k] * b[k * 3 + j];
      out[i * 3 + j] = s;
    }
  return out;
}

function determinant3(m: number[]): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

/** True when the 3×3 block is orthonormal (a rotation or reflection). */
function isOrthonormal3(m: number[]): boolean {
  const dot = (a: number[], b: number[]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const r0 = [m[0], m[1], m[2]];
  const r1 = [m[3], m[4], m[5]];
  const r2 = [m[6], m[7], m[8]];
  const eq = (v: number, t: number) => Math.abs(v - t) <= APPROX;
  return (
    eq(dot(r0, r0), 1) &&
    eq(dot(r1, r1), 1) &&
    eq(dot(r2, r2), 1) &&
    eq(dot(r0, r1), 0) &&
    eq(dot(r0, r2), 0) &&
    eq(dot(r1, r2), 0)
  );
}

/** True when the 4×4 block is affine with no translation and unit bottom row. */
function hasNoTranslation(m: number[]): boolean {
  const nearZero = (v: number) => Math.abs(v) <= APPROX;
  return (
    nearZero(m[3]) &&
    nearZero(m[7]) &&
    nearZero(m[11]) &&
    nearZero(m[12]) &&
    nearZero(m[13]) &&
    nearZero(m[14]) &&
    Math.abs(m[15] - 1) <= APPROX
  );
}

function matrix3Of(m: number[]): number[] {
  return [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
}

/**
 * Quaternion of a row-major 3×3 rotation matrix. The renderer's rotation is the
 * **inverse** of jsurf's combined rotation, so the returned quaternion is the
 * conjugate of the matrix's rotation.
 */
function inverseQuaternionOf(m: number[]): {
  w: number;
  x: number;
  y: number;
  z: number;
} {
  const m00 = m[0],
    m01 = m[1],
    m02 = m[2],
    m10 = m[3],
    m11 = m[4],
    m12 = m[5],
    m20 = m[6],
    m21 = m[7],
    m22 = m[8];
  const trace = m00 + m11 + m22;
  let w: number, x: number, y: number, z: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return { w, x: -x, y: -y, z: -z };
}

function colorToHex(value: string): string | null {
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n)))
    return null;
  const channel = (c: number) =>
    Math.round(Math.min(1, Math.max(0, c)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(parts[0])}${channel(parts[1])}${channel(parts[2])}`;
}

// --- conversion -------------------------------------------------------------

function rgbTuple(
  value: string | undefined,
  where: string,
  issues: JsurfIssue[],
): [number, number, number] | null {
  if (value === undefined) return null;
  const v = parseVec3(value);
  if (!v) issues.push({ severity: "error", where, message: "malformed color" });
  return v;
}

interface RotationScale {
  rotation: { w: number; x: number; y: number; z: number };
  scale: number;
}

/**
 * Combine `transform_matrix`/`rotation_matrix` (rotation) with
 * `surface_transform_matrix`/`scale_factor` (uniform scale) into the renderer's
 * rotation quaternion and zoom. Pushes errors for translation, non-uniform
 * scale, or a reflected/ill-formed rotation.
 */
function resolveRotationScale(
  props: Record<string, string>,
  errors: JsurfIssue[],
  warnings: JsurfIssue[],
): RotationScale {
  let transformRot = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  const applyRotationMatrix = (raw: string, where: string): number[] | null => {
    const m = parseMatrix4(raw);
    if (!m) {
      errors.push({
        severity: "error",
        where,
        message: "malformed 4×4 matrix",
      });
      return null;
    }
    if (!hasNoTranslation(m)) {
      errors.push({
        severity: "error",
        where,
        message: "translation is not representable (only rotation)",
      });
      return null;
    }
    const r = matrix3Of(m);
    if (!isOrthonormal3(r) || determinant3(r) < 0) {
      errors.push({
        severity: "error",
        where,
        message: "matrix is not a pure rotation (scale/shear/reflection)",
      });
      return null;
    }
    return r;
  };

  const transformRaw = props["transform_matrix"];
  if (transformRaw !== undefined) {
    const r = applyRotationMatrix(transformRaw, "transform_matrix");
    if (!r) throw CONVERSION_ABORTED;
    transformRot = r;
  }
  const rotationRaw = props["rotation_matrix"];
  if (rotationRaw !== undefined) {
    const r = applyRotationMatrix(rotationRaw, "rotation_matrix");
    if (!r) throw CONVERSION_ABORTED;
    transformRot = multiply3(transformRot, r);
  }

  let surfaceRot = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let surfaceScale = 1;

  const surfaceRaw = props["surface_transform_matrix"];
  if (surfaceRaw !== undefined) {
    const m = parseMatrix4(surfaceRaw);
    if (!m) {
      errors.push({
        severity: "error",
        where: "surface_transform_matrix",
        message: "malformed 4×4 matrix",
      });
      throw CONVERSION_ABORTED;
    }
    if (!hasNoTranslation(m)) {
      errors.push({
        severity: "error",
        where: "surface_transform_matrix",
        message: "translation is not representable",
      });
      throw CONVERSION_ABORTED;
    }
    const s = matrix3Of(m);
    const det = determinant3(s);
    if (det <= 0) {
      errors.push({
        severity: "error",
        where: "surface_transform_matrix",
        message: "reflection is not representable",
      });
      throw CONVERSION_ABORTED;
    }
    const k = Math.cbrt(det);
    const r = s.map((v) => v / k);
    if (!isOrthonormal3(r)) {
      errors.push({
        severity: "error",
        where: "surface_transform_matrix",
        message: "non-uniform scale is not representable",
      });
      throw CONVERSION_ABORTED;
    }
    surfaceRot = r;
    surfaceScale = k;
  }

  const scaleFactorRaw = props["scale_factor"];
  let scaleFactor = 1;
  if (scaleFactorRaw !== undefined) {
    const n = parseFinite(scaleFactorRaw);
    if (n === null) {
      errors.push({
        severity: "error",
        where: "scale_factor",
        message: "malformed number",
      });
      throw CONVERSION_ABORTED;
    }
    scaleFactor = Math.pow(10, n);
  }

  const jsurfScale = surfaceScale * scaleFactor;
  let scale = 1 / jsurfScale;
  if (scale < SCALE_MIN || scale > SCALE_MAX) {
    warnings.push({
      severity: "warning",
      where: "scale_factor",
      message: `zoom ${scale} clamped to [${SCALE_MIN}, ${SCALE_MAX}]`,
    });
    scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, scale));
  }

  const total = multiply3(surfaceRot, transformRot);
  return { rotation: inverseQuaternionOf(total), scale };
}

/** Internal sentinel: an issue was pushed and conversion must stop early. */
const CONVERSION_ABORTED = Symbol("jsurf-conversion-aborted");

function materialWarnings(
  props: Record<string, string>,
  warnings: JsurfIssue[],
): void {
  const read = (prefix: string, name: string, fallback: number): number => {
    const raw = props[`${prefix}_${name}`];
    if (raw === undefined) return fallback;
    return parseFinite(raw) ?? fallback;
  };
  const divergent: string[] = [];
  for (const side of ["front_material", "back_material"]) {
    const ambient = read(
      side,
      "ambient_intensity",
      JSURF_MATERIAL_DEFAULTS.ambient,
    );
    const diffuse = read(
      side,
      "diffuse_intensity",
      JSURF_MATERIAL_DEFAULTS.diffuse,
    );
    const specular = read(
      side,
      "specular_intensity",
      read(side, "specular_iIntensity", JSURF_MATERIAL_DEFAULTS.specular),
    );
    const shininess = read(
      side,
      "shininess",
      JSURF_MATERIAL_DEFAULTS.shininess,
    );
    if (Math.abs(ambient - BACKEND_MATERIAL.ambient) > APPROX)
      divergent.push(`${side}_ambient_intensity`);
    if (Math.abs(diffuse - BACKEND_MATERIAL.diffuse) > APPROX)
      divergent.push(`${side}_diffuse_intensity`);
    if (Math.abs(specular - BACKEND_MATERIAL.specular) > APPROX)
      divergent.push(`${side}_specular_intensity`);
    if (Math.abs(shininess - BACKEND_MATERIAL.shininess) > APPROX)
      divergent.push(`${side}_shininess`);
  }
  if (divergent.length > 0)
    warnings.push({
      severity: "warning",
      where: divergent[0],
      message:
        `material parameters ignored (${divergent.join(", ")}); the ` +
        `renderer uses fixed jsurf Phong values`,
    });
}

function lightWarnings(
  props: Record<string, string>,
  warnings: JsurfIssue[],
): void {
  const near = (a: number, b: number) => Math.abs(a - b) <= APPROX;
  let matches = true;
  for (let i = 0; i < 8; i++) {
    const status = props[`light_status_${i}`] ?? (i === 0 ? "ON" : "OFF");
    if (i < 3) {
      if (status !== "ON") matches = false;
      const position = rgbTuple(
        props[`light_position_${i}`],
        `light_position_${i}`,
        [],
      );
      const intensityRaw = props[`light_intensity_${i}`];
      const intensity =
        intensityRaw === undefined ? 1 : parseFinite(intensityRaw);
      if (
        !position ||
        intensity === null ||
        !CANONICAL_LIGHTS[i].position.every((v, k) => near(v, position[k])) ||
        !near(intensity, CANONICAL_LIGHTS[i].intensity)
      )
        matches = false;
    } else if (status !== "OFF") {
      matches = false;
    }
  }
  if (!matches)
    warnings.push({
      severity: "warning",
      where: "light_status_0",
      message: "lights are not imported; the renderer uses a fixed 3-light rig",
    });
}

/**
 * Convert a `.jsurf` document to a complete v1 wire state. Never throws: all
 * failures are returned in the result. On success the state has every field,
 * so it can be fed straight to {@link BasicRenderer.validateState} /
 * {@link jsurfToState}.
 */
export function jsurfToWireState(text: string): JsurfConversionResult {
  const props = parseJsurf(text);
  const errors: JsurfIssue[] = [];
  const warnings: JsurfIssue[] = [];

  const equation = props["surface_equation"];
  if (equation === undefined || equation.trim() === "") {
    errors.push({
      severity: "error",
      where: "surface_equation",
      message: "missing surface equation",
    });
    return { ok: false, errors, warnings };
  }
  try {
    analyzeSurface(equation);
  } catch (e) {
    if (e instanceof ParseError) {
      errors.push({
        severity: "error",
        where: "surface_equation",
        message: e.message,
        code: e.code,
        pos: e.pos,
        end: e.end,
        input: e.input,
      });
      return { ok: false, errors, warnings };
    }
    throw e;
  }

  const parameters: Record<string, number> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!key.startsWith("surface_parameter_")) continue;
    const name = key.slice("surface_parameter_".length);
    const n = parseFinite(value);
    if (n === null) {
      errors.push({
        severity: "error",
        where: key,
        message: "malformed parameter value",
      });
      continue;
    }
    parameters[name] = n;
  }

  const front = rgbTuple(
    props["front_material_color"],
    "front_material_color",
    errors,
  );
  const back = rgbTuple(
    props["back_material_color"],
    "back_material_color",
    errors,
  );
  const background = rgbTuple(
    props["background_color"],
    "background_color",
    errors,
  );

  if (front) {
    for (const [i, c] of front.entries())
      if (c < -APPROX || c > 1 + APPROX)
        warnings.push({
          severity: "warning",
          where: "front_material_color",
          message: `component ${i} (${c}) outside [0, 1]; clamped`,
        });
  }
  if (back) {
    for (const [i, c] of back.entries())
      if (c < -APPROX || c > 1 + APPROX)
        warnings.push({
          severity: "warning",
          where: "back_material_color",
          message: `component ${i} (${c}) outside [0, 1]; clamped`,
        });
  }
  if (background) {
    for (const [i, c] of background.entries())
      if (c < -APPROX || c > 1 + APPROX)
        warnings.push({
          severity: "warning",
          where: "background_color",
          message: `component ${i} (${c}) outside [0, 1]; clamped`,
        });
  }

  let rotation: { w: number; x: number; y: number; z: number } = {
    w: 1,
    x: 0,
    y: 0,
    z: 0,
  };
  let scale = 1;
  try {
    const rs = resolveRotationScale(props, errors, warnings);
    rotation = rs.rotation;
    scale = rs.scale;
  } catch (e) {
    if (e !== CONVERSION_ABORTED) throw e;
  }

  const cameraType = props["camera_type"] ?? "ORTHOGRAPHIC_CAMERA";
  let fov = 0;
  if (cameraType === "PERSPECTIVE_CAMERA") {
    const fovRaw = props["camera_fov_y"];
    fov = fovRaw === undefined ? 60 : (parseFinite(fovRaw) ?? 60);
    if (fov <= 0 || fov >= 180)
      warnings.push({
        severity: "warning",
        where: "camera_fov_y",
        message: `fov ${fov} outside (0, 180); clamped by the renderer`,
      });
  } else if (cameraType !== "ORTHOGRAPHIC_CAMERA") {
    warnings.push({
      severity: "warning",
      where: "camera_type",
      message: `unknown camera type "${cameraType}"; using orthographic`,
    });
  }

  materialWarnings(props, warnings);
  lightWarnings(props, warnings);

  if (errors.length > 0) return { ok: false, errors, warnings };

  const state: BasicRendererStateV1Partial = {
    version: "1",
    equation,
    parameters,
    positiveColor: front
      ? colorToHex(props["front_material_color"])!
      : "#808080",
    negativeColor: back ? colorToHex(props["back_material_color"])! : "#808080",
    backgroundColor: background
      ? colorToHex(props["background_color"])!
      : "#ffffff",
    opacity: 1,
    backgroundOpacity: 1,
    fov,
    scale,
    rotation,
  };
  return { ok: true, state, warnings };
}

/**
 * Convert a `.jsurf` document to a {@link ValidatedBasicRendererState} ready
 * for {@link BasicRenderer.setState}. The wire state is minted through
 * {@link BasicRenderer.validateState} (the only sanctioned brand), so an
 * invalid equation surfaces here as `reason: "equation"`.
 */
export function jsurfToState(text: string): JsurfStateResult {
  const conversion = jsurfToWireState(text);
  if (!conversion.ok) {
    const equationError = conversion.errors.find(
      (i) => i.where === "surface_equation",
    );
    const lead = equationError ?? conversion.errors[0];
    return {
      ok: false,
      reason: equationError ? "equation" : "jsurf",
      message: conversion.errors.map((i) => i.message).join("; "),
      code: lead?.code,
      pos: lead?.pos,
      end: lead?.end,
      input: lead?.input,
      warnings: conversion.warnings,
    };
  }
  const validated = BasicRenderer.validateState(conversion.state);
  if (!validated.ok)
    return {
      ok: false,
      reason: validated.reason,
      message: validated.message,
      warnings: conversion.warnings,
    };
  return { ok: true, state: validated.state, warnings: conversion.warnings };
}
