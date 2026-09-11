import type { SurfaceSpec } from "./surface-spec";

/**
 * Versioned settings persistence (ticket 05). Everything lives under ONE
 * localStorage key as `{ version, … }`. On load: no data → fresh defaults;
 * missing/mismatched version → the entry is deleted and a user-facing notice
 * is shown (no migration of pre-version data; legacy keys like
 * `tsl.material.linkState` are left orphaned, never read).
 */

export const STORAGE_KEY = "tsl.surfaces";
/** Bump whenever the stored shape changes; old versions are discarded. */
export const STORAGE_VERSION = 1;

export interface StoredMaterial {
  baseColor: string;
  metalness: number;
  roughness: number;
  alpha: number;
  backBaseColor: string;
  backMetalness: number;
  backRoughness: number;
  backAlpha: number;
  linkState: {
    baseColor: boolean;
    metalness: boolean;
    roughness: boolean;
    alpha: boolean;
  };
}

export interface StoredSurface {
  expression: string;
  enabled: boolean;
  approxDegree: number;
  material: StoredMaterial;
}

export interface StoredSettings {
  version: number;
  sharedDefs: string;
  zoom: number;
  surfaces: StoredSurface[];
}

/** Outcome of a load attempt; `notice` is shown to the user when set. */
export type LoadResult =
  | { kind: "fresh" }
  | { kind: "restored"; settings: StoredSettings }
  | { kind: "reset"; notice: string };

const hexOf = (c: { r: number; g: number; b: number }): string =>
  "#" +
  [c.r, c.g, c.b]
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

export function serializeSurface(spec: SurfaceSpec): StoredSurface {
  const m = spec.material;
  return {
    expression: spec.expression,
    enabled: spec.enabled.value,
    approxDegree: spec.approxDegree,
    material: {
      baseColor: hexOf(m.baseColor.value),
      metalness: m.metalness.value,
      roughness: m.roughness.value,
      alpha: m.alpha.value,
      backBaseColor: hexOf(m.backBaseColor.value),
      backMetalness: m.backMetalness.value,
      backRoughness: m.backRoughness.value,
      backAlpha: m.backAlpha.value,
      // Link state is UI-side (SurfaceRow); filled in by the caller.
      linkState: {
        baseColor: false,
        metalness: false,
        roughness: false,
        alpha: false,
      },
    },
  };
}

export function applyStoredMaterial(
  spec: SurfaceSpec,
  m: StoredMaterial,
): void {
  spec.material.setBaseColor(m.baseColor);
  spec.material.setMetalness(m.metalness);
  spec.material.setRoughness(m.roughness);
  spec.material.setAlpha(m.alpha);
  spec.material.setBackBaseColor(m.backBaseColor);
  spec.material.setBackMetalness(m.backMetalness);
  spec.material.setBackRoughness(m.backRoughness);
  spec.material.setBackAlpha(m.backAlpha);
}

export function loadSettings(
  storage: Pick<Storage, "getItem" | "removeItem">,
): LoadResult {
  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch {
    return { kind: "fresh" };
  }
  if (raw === null) return { kind: "fresh" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {}
    return {
      kind: "reset",
      notice: "Stored settings were unreadable and have been reset.",
    };
  }
  const version = (parsed as { version?: unknown })?.version;
  if (typeof version !== "number") {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {}
    return {
      kind: "reset",
      notice: "Stored settings had no version and have been reset.",
    };
  }
  if (version !== STORAGE_VERSION) {
    try {
      storage.removeItem(STORAGE_KEY);
    } catch {}
    return {
      kind: "reset",
      notice: `Stored settings (v${version}) are from an incompatible version and have been reset.`,
    };
  }
  return { kind: "restored", settings: parsed as StoredSettings };
}

export function saveSettings(
  storage: Pick<Storage, "setItem">,
  settings: Omit<StoredSettings, "version">,
): void {
  try {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, ...settings }),
    );
  } catch {}
}
