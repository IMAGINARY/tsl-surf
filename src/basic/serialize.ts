/**
 * JSON-safe wire format for {@link BasicRenderer} state. Three-free and
 * dependency-light, so the schema can be unit-tested under plain node.
 *
 * A wire document mirrors {@link BasicRendererOptions} but carries only
 * primitives: colors are sRGB `#rgb`/`#rrggbb` hex strings, the rotation is a
 * named `{ w, x, y, z }` object. The version field discriminates the state
 * union — {@link BasicRendererStateV1} today — so future formats extend the
 * union without touching call sites.
 *
 * Conversion to/from the live renderer's three.js objects lives in
 * `basic-renderer.ts` (`validateState` / `export`); this module owns only the
 * shape contract and its validation.
 */

/** Current wire-format version. */
export const BASIC_STATE_VERSION = "1" as const;

/** Version literal type of the current wire format. */
export type BasicRendererStateVersion = typeof BASIC_STATE_VERSION;

/** Wire state, version 1. */
export interface BasicRendererStateV1 {
  version: "1";
  equation: string;
  parameters: Record<string, number>;
  /** Positive-side (`F > 0`) color as an sRGB `#rgb`/`#rrggbb` string. */
  positiveColor: string;
  /** Negative-side (`F < 0`) color as an sRGB `#rgb`/`#rrggbb` string. */
  negativeColor: string;
  /** Surface opacity in [0, 1]. */
  opacity: number;
  /** Background color as an sRGB `#rgb`/`#rrggbb` string. */
  backgroundColor: string;
  /** Background opacity in [0, 1]. */
  backgroundOpacity: number;
  /** Camera fov in degrees; 0 selects the orthographic camera. */
  fov: number;
  /** Surface scale. */
  scale: number;
  /** Surface rotation, as quaternion components. */
  rotation: { w: number; x: number; y: number; z: number };
}

/** Discriminated union of every supported wire state (only v1 today). */
export type BasicRendererState = BasicRendererStateV1;

/**
 * A validated v1 document with every optional field absent. Only the `version`
 * discriminant is guaranteed; present fields are validated and carried,
 * absent ones are filled from a base/default state by the caller.
 */
export type BasicRendererStateV1Partial = { version: "1" } & Partial<
  Omit<BasicRendererStateV1, "version">
>;

/** Schema/version failure from {@link validateBasicStateShape}. */
export interface StateSchemaFailure {
  ok: false;
  /** `version` for a missing/unsupported version; `schema` for a bad field. */
  reason: "version" | "schema";
  message: string;
}

/** Result of {@link validateBasicStateShape}. */
export type StateShapeResult =
  { ok: true; state: BasicRendererStateV1Partial } | StateSchemaFailure;

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const COLOR_FIELDS = [
  "positiveColor",
  "negativeColor",
  "backgroundColor",
] as const;
const NUMBER_FIELDS = ["opacity", "backgroundOpacity", "fov", "scale"] as const;
const ROTATION_FIELDS = ["w", "x", "y", "z"] as const;

/**
 * Validate the shape of an untrusted wire document. Requires a supported
 * `version`; every other field is optional (validated when present, omitted
 * from the result when absent). Unknown fields are ignored. Throws nothing —
 * all failures are returned as {@link StateSchemaFailure}.
 */
export function validateBasicStateShape(value: unknown): StateShapeResult {
  if (!isRecord(value))
    return {
      ok: false,
      reason: "schema",
      message: "state must be a JSON object",
    };

  const version = value.version;
  if (typeof version !== "string")
    return {
      ok: false,
      reason: "version",
      message: "missing or non-string state version",
    };
  if (version !== BASIC_STATE_VERSION)
    return {
      ok: false,
      reason: "version",
      message: `unsupported state version: ${version}`,
    };

  const state: BasicRendererStateV1Partial = { version: BASIC_STATE_VERSION };
  const fail = (field: string, expected: string): StateSchemaFailure => ({
    ok: false,
    reason: "schema",
    message: `invalid "${field}": expected ${expected}`,
  });

  if (value.equation !== undefined) {
    if (typeof value.equation !== "string") return fail("equation", "a string");
    state.equation = value.equation;
  }

  if (value.parameters !== undefined) {
    if (!isRecord(value.parameters))
      return fail("parameters", "an object of finite numbers");
    const parameters: Record<string, number> = {};
    for (const [name, v] of Object.entries(value.parameters)) {
      if (!isFiniteNumber(v))
        return fail(`parameters.${name}`, "a finite number");
      parameters[name] = v;
    }
    state.parameters = parameters;
  }

  for (const field of COLOR_FIELDS) {
    const color = value[field];
    if (color === undefined) continue;
    if (typeof color !== "string" || !HEX_COLOR.test(color))
      return fail(field, "a #rgb or #rrggbb hex string");
    state[field] = color;
  }

  for (const field of NUMBER_FIELDS) {
    const n = value[field];
    if (n === undefined) continue;
    if (!isFiniteNumber(n)) return fail(field, "a finite number");
    state[field] = n;
  }

  if (value.rotation !== undefined) {
    const r = value.rotation;
    if (!isRecord(r)) return fail("rotation", "an object with w, x, y, z");
    for (const key of ROTATION_FIELDS) {
      if (!isFiniteNumber(r[key]))
        return fail(`rotation.${key}`, "a finite number");
    }
    state.rotation = {
      w: r.w as number,
      x: r.x as number,
      y: r.y as number,
      z: r.z as number,
    };
  }

  return { ok: true, state };
}
