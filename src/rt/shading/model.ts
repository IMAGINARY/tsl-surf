import type {
  SurfaceMaterialPair,
  SurfaceMaterialProperties,
} from "../material";
import {
  SurfaceBasicMaterialProperties,
  SurfaceLambertMaterialProperties,
  SurfacePhongMaterialProperties,
  SurfacePhysicalMaterialProperties,
  SurfaceStandardMaterialProperties,
  SurfaceToonMaterialProperties,
} from "../material";
import type { ShadingBackend } from "./types";
import { BasicBackend } from "./basic";
import { LambertBackend } from "./lambert";
import { PhongBackend } from "./phong";
import {
  PhysicalBackend,
  NO_PHYSICAL_FEATURES,
  type PhysicalFeatures,
} from "./physical";
import { StandardBackend } from "./standard";
import { ToonBackend } from "./toon";

/**
 * The selectable lighting-material models. Structural: the choice fixes the
 * backend (lighting model), the material property class, and therefore the
 * shader — switching is a rebuild. The per-model channel mapping (material
 * properties → backend channels) is documented in `./README.md`.
 */
export type SurfaceModelKind =
  "basic" | "lambert" | "phong" | "toon" | "standard" | "physical";

/** All model kinds, in selector order. */
export const SURFACE_MODEL_KINDS: readonly SurfaceModelKind[] = [
  "basic",
  "lambert",
  "phong",
  "toon",
  "standard",
  "physical",
];

/** The model used when none is specified. */
export const DEFAULT_SURFACE_MODEL: SurfaceModelKind = "standard";

/** Type guard for a raw (e.g. URL) model value. */
export function isSurfaceModelKind(value: unknown): value is SurfaceModelKind {
  return (
    typeof value === "string" &&
    (SURFACE_MODEL_KINDS as readonly string[]).includes(value)
  );
}

/** Parse a model kind, falling back to the default for unknown/absent values. */
export function parseSurfaceModelKind(
  value: string | null | undefined,
): SurfaceModelKind {
  return isSurfaceModelKind(value) ? value : DEFAULT_SURFACE_MODEL;
}

/**
 * Build the shading backend for a model. The returned backend is typed over
 * the common {@link SurfaceMaterialProperties} base; each concrete backend
 * reads the channel subset its model needs, so a pair created by
 * {@link createMaterialPair} for the same kind always carries those fields.
 */
export function createShadingBackend(
  kind: SurfaceModelKind,
  features: PhysicalFeatures = NO_PHYSICAL_FEATURES,
): ShadingBackend<SurfaceMaterialProperties> {
  switch (kind) {
    case "basic":
      return new BasicBackend();
    case "lambert":
      return new LambertBackend();
    case "phong":
      return new PhongBackend();
    case "toon":
      return new ToonBackend();
    case "physical":
      return new PhysicalBackend(features);
    case "standard":
      return new StandardBackend();
  }
}

/**
 * Build one surface's front/back material property pair for a model. The
 * concrete instances are what the backend's `select` reads at render time; the
 * return type is widened to the common base so callers can hold a single spec
 * list regardless of model.
 */
export function createMaterialPair(
  kind: SurfaceModelKind,
): SurfaceMaterialPair<SurfaceMaterialProperties> {
  switch (kind) {
    case "basic":
      return {
        front: new SurfaceBasicMaterialProperties(),
        back: new SurfaceBasicMaterialProperties(),
      };
    case "lambert":
      return {
        front: new SurfaceLambertMaterialProperties(),
        back: new SurfaceLambertMaterialProperties(),
      };
    case "phong":
      return {
        front: new SurfacePhongMaterialProperties(),
        back: new SurfacePhongMaterialProperties(),
      };
    case "toon":
      return {
        front: new SurfaceToonMaterialProperties(),
        back: new SurfaceToonMaterialProperties(),
      };
    case "physical":
      return {
        front: new SurfacePhysicalMaterialProperties(),
        back: new SurfacePhysicalMaterialProperties(),
      };
    case "standard":
      return {
        front: new SurfaceStandardMaterialProperties(),
        back: new SurfaceStandardMaterialProperties(),
      };
  }
}
