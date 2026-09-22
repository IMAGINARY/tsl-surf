import { MeshPhysicalNodeMaterial } from "three/webgpu";
import type { SurfacePhysicalMaterialProperties } from "../material";
import {
  BaseShadingBackend,
  setNode,
  type ShadingChannel,
  type StockNodeMaterial,
} from "./base";

/**
 * Optional features of the physical lighting model this backend can compile in.
 * Enabling one is **structural**: the stock `MeshPhysicalNodeMaterial` decides
 * each feature with a `use*` getter (`clearcoat > 0 || clearcoatNode !== null`,
 * …), and our per-hit values are always nodes, so the feature is selected by
 * explicitly setting (or leaving null) the corresponding `*Node` input at build
 * time. That bakes the feature set into straight-line WGSL, so a change needs a
 * rebuild. Feature *values* stay value-level uniforms.
 */
export type PhysicalFeatureName =
  "clearcoat" | "sheen" | "iridescence" | "retroreflection";

/** Feature names this backend implements, in a stable order. */
export const PHYSICAL_FEATURE_NAMES: readonly PhysicalFeatureName[] = [
  "clearcoat",
  "sheen",
  "iridescence",
  "retroreflection",
];

/**
 * `PhysicalLightingModel` features this backend deliberately does NOT implement,
 * with the reason:
 *
 * - `anisotropy` derives its tangent frame from `TBNViewMatrix`, i.e. UV/tangent
 *   attributes. The ray-traced surface has neither, and the proxy box carries
 *   no `tangent` attribute, so there is no meaningful anisotropic frame.
 * - `transmission` (and `dispersion`, which requires it) samples the framebuffer
 *   (`viewportMipTexture` / `context.backdrop`) at a refracted screen position.
 *   That is a screen-space effect fundamentally incompatible with evaluating
 *   many hits per fragment in a single forward pass — the background behind a
 *   hit does not exist yet when the hit is shaded.
 */
export const PHYSICAL_FEATURES_INFEASIBLE: readonly string[] = [
  "anisotropy",
  "transmission",
  "dispersion",
];

/** Which optional physical features are compiled in (all off by default). */
export type PhysicalFeatures = Readonly<Record<PhysicalFeatureName, boolean>>;

/** All features disabled: Physical reduces to Standard's BSDF. */
export const NO_PHYSICAL_FEATURES: PhysicalFeatures = {
  clearcoat: false,
  sheen: false,
  iridescence: false,
  retroreflection: false,
};

/**
 * Parse a `?features=clearcoat,sheen` list. Unknown names are ignored;
 * recognised-but-infeasible names are warned about and ignored. Enabling a
 * feature is structural (a rebuild), so this is read once at bootstrap.
 */
export function parsePhysicalFeatures(
  value: string | null | undefined,
): PhysicalFeatures {
  const out: Record<PhysicalFeatureName, boolean> = { ...NO_PHYSICAL_FEATURES };
  if (!value) return out;
  for (const raw of value.split(",")) {
    const name = raw.trim();
    if (!name) continue;
    if ((PHYSICAL_FEATURE_NAMES as readonly string[]).includes(name)) {
      out[name as PhysicalFeatureName] = true;
    } else if (PHYSICAL_FEATURES_INFEASIBLE.includes(name)) {
      console.warn(
        `tsl-surf: physical feature "${name}" is not supported by the ` +
          `ray-traced backend (see AGENTS.md); ignoring.`,
      );
    }
  }
  return out;
}

/**
 * `ShadingBackend` for the physically-based model, driving a stock
 * `MeshPhysicalNodeMaterial`. Construct with a {@link PhysicalFeatures} config
 * to compile optional features in; the default (all off) reduces to Standard's
 * BSDF. See `base.ts` for the shared layout-`Fn` / `overrideNodes` scaffold.
 *
 * The stock material falls back to `builder.material` (our
 * `ImplicitSurfaceNodeMaterial`) for its IOR / specular-intensity / specular
 * color, which lacks those properties, so all three are supplied as per-surface
 * channel nodes. The `SurfacePhysicalMaterialProperties` defaults
 * (`ior = 1.5`, `specularColor = white`, `specularIntensity = 1`) reproduce
 * Standard's fixed 0.04 dielectric F0.
 *
 * Channels: `color` (vec3), `metalness` (float), `roughness` (float),
 * `opacity` (float), `ior` (float), `specularColor` (vec3),
 * `specularIntensity` (float), plus one per enabled feature (`clearcoat`,
 * `clearcoatRoughness`, `sheen` vec3, `sheenRoughness`, `iridescence`,
 * `iridescenceIOR`, `iridescenceThickness`, `retroreflectivity`). The enabled
 * channels are the whole `channels()` set — the shade Fn declares exactly them.
 */
export class PhysicalBackend extends BaseShadingBackend<SurfacePhysicalMaterialProperties> {
  constructor(
    private readonly features: PhysicalFeatures = NO_PHYSICAL_FEATURES,
  ) {
    super();
  }

  protected makeStockMaterial(): StockNodeMaterial {
    return new MeshPhysicalNodeMaterial();
  }

  protected channels(): readonly ShadingChannel<SurfacePhysicalMaterialProperties>[] {
    const features = this.features;
    const channels: ShadingChannel<SurfacePhysicalMaterialProperties>[] = [
      {
        name: "metalness",
        type: "float",
        source: (p) => p.metalness,
        assign: setNode("metalnessNode"),
      },
      {
        name: "roughness",
        type: "float",
        source: (p) => p.roughness,
        assign: setNode("roughnessNode"),
      },
      {
        name: "ior",
        type: "float",
        source: (p) => p.ior,
        assign: setNode("iorNode"),
      },
      {
        name: "specularColor",
        type: "vec3",
        source: (p) => p.specularColor.rgb,
        assign: setNode("specularColorNode"),
      },
      {
        name: "specularIntensity",
        type: "float",
        source: (p) => p.specularIntensity,
        assign: setNode("specularIntensityNode"),
      },
    ];
    // Set ONLY the enabled features' node inputs. The stock `use*` getters test
    // `this.<feature>Node !== null` (a positive numeric property may also enable
    // it), so leaving them out keeps the model compiled without the feature even
    // though our per-hit values are always nodes.
    if (features.clearcoat) {
      channels.push(
        {
          name: "clearcoat",
          type: "float",
          source: (p) => p.clearcoat,
          assign: setNode("clearcoatNode"),
        },
        {
          name: "clearcoatRoughness",
          type: "float",
          source: (p) => p.clearcoatRoughness,
          assign: setNode("clearcoatRoughnessNode"),
        },
      );
    }
    if (features.sheen) {
      channels.push(
        {
          name: "sheen",
          type: "vec3",
          source: (p) => p.sheen.rgb,
          assign: setNode("sheenNode"),
        },
        {
          name: "sheenRoughness",
          type: "float",
          source: (p) => p.sheenRoughness,
          assign: setNode("sheenRoughnessNode"),
        },
      );
    }
    if (features.iridescence) {
      channels.push(
        {
          name: "iridescence",
          type: "float",
          source: (p) => p.iridescence,
          assign: setNode("iridescenceNode"),
        },
        {
          name: "iridescenceIOR",
          type: "float",
          source: (p) => p.iridescenceIOR,
          assign: setNode("iridescenceIORNode"),
        },
        {
          name: "iridescenceThickness",
          type: "float",
          source: (p) => p.iridescenceThickness,
          assign: setNode("iridescenceThicknessNode"),
        },
      );
    }
    if (features.retroreflection) {
      channels.push({
        name: "retroreflectivity",
        type: "float",
        source: (p) => p.retroreflectivity,
        assign: setNode("retroreflectivityNode"),
      });
    }
    return channels;
  }
}
