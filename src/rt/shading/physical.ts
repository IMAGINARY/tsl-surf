import { Fn, select, vec3, vec4 } from "three/tsl";
import { MeshPhysicalNodeMaterial } from "three/webgpu";
import type { LightsNode, NodeBuilder } from "three/webgpu";
import type Node from "three/src/nodes/core/Node.js";
import { localPointToView, localVectorToView } from "../transform";
import type { SurfacePhysicalMaterialProperties } from "../material";
import type { Vec3Node } from "../types";
import type {
  ChannelValues,
  HitShadingInputs,
  PreparedShading,
  ShadingBackend,
} from "./types";
import { faceForwardNormal, overrideHitGeometry } from "./geometry";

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

/** Per-hit channels handed to the shade Fn (the layout carries the enabled ones). */
type PhysicalShadeArgs = {
  point: Vec3Node;
  normal: Node<"vec3">;
  viewDir: Node<"vec3">;
  color: Node<"vec3">;
  metalness: Node<"float">;
  roughness: Node<"float">;
  alpha: Node<"float">;
  ior: Node<"float">;
  specularColor: Node<"vec3">;
  specularIntensity: Node<"float">;
  clearcoat: Node<"float">;
  clearcoatRoughness: Node<"float">;
  sheen: Node<"vec3">;
  sheenRoughness: Node<"float">;
  iridescence: Node<"float">;
  iridescenceIOR: Node<"float">;
  iridescenceThickness: Node<"float">;
  retroreflectivity: Node<"float">;
};

/**
 * `ShadingBackend` for the physically-based model, driving a stock
 * `MeshPhysicalNodeMaterial`. Construct with a {@link PhysicalFeatures} config
 * to compile optional features in; the default (all off) reduces to Standard's
 * BSDF. See `standard.ts` for the layout-`Fn` / `overrideNodes` rationale.
 *
 * The stock material falls back to `builder.material` (our
 * `ImplicitSurfaceNodeMaterial`) for its IOR / specular-intensity / specular
 * color, which lacks those properties, so all three are supplied as per-surface
 * channel nodes. The `SurfacePhysicalMaterialProperties` defaults
 * (`ior = 1.5`, `specularColor = white`, `specularIntensity = 1`) reproduce
 * Standard's fixed 0.04 dielectric F0.
 *
 * Channels: `color` (vec3), `metalness` (float), `roughness` (float),
 * `alpha` (float), `ior` (float), `specularColor` (vec3),
 * `specularIntensity` (float), plus one per enabled feature (`clearcoat`,
 * `clearcoatRoughness`, `sheen` vec3, `sheenRoughness`, `iridescence`,
 * `iridescenceIOR`, `iridescenceThickness`, `retroreflectivity`). `select`
 * returns the whole superset; the Fn only declares the enabled channels.
 */
export class PhysicalBackend implements ShadingBackend<SurfacePhysicalMaterialProperties> {
  constructor(
    private readonly features: PhysicalFeatures = NO_PHYSICAL_FEATURES,
  ) {}

  prepare(builder: NodeBuilder, _lightsNode: LightsNode): PreparedShading {
    const stock = new MeshPhysicalNodeMaterial();
    stock.lights = true;
    const features = this.features;

    const normalVar = vec3(0, 0, 1).toVar();
    const viewDirVar = vec3(0, 0, 1).toVar();
    const positionVar = vec3(0).toVar();

    // The layout's inputs depend on which features are compiled in; build both
    // the layout object and the call-site argument object in JS. `a` is
    // accessed by property (not destructured) because the arg set is dynamic.
    const layout: { [name: string]: string; return: string } = {
      return: "vec4",
    };
    const arg = (name: string, type: string): void => {
      layout[name] = type;
    };
    arg("point", "vec3");
    arg("normal", "vec3");
    arg("viewDir", "vec3");
    arg("color", "vec3");
    arg("metalness", "float");
    arg("roughness", "float");
    arg("alpha", "float");
    arg("ior", "float");
    arg("specularColor", "vec3");
    arg("specularIntensity", "float");
    if (features.clearcoat) {
      arg("clearcoat", "float");
      arg("clearcoatRoughness", "float");
    }
    if (features.sheen) {
      arg("sheen", "vec3");
      arg("sheenRoughness", "float");
    }
    if (features.iridescence) {
      arg("iridescence", "float");
      arg("iridescenceIOR", "float");
      arg("iridescenceThickness", "float");
    }
    if (features.retroreflection) {
      arg("retroreflectivity", "float");
    }

    const shadeFn = Fn((a: PhysicalShadeArgs) => {
      const viewPoint = localPointToView(a.point);
      const viewNormal = localVectorToView(
        faceForwardNormal(a.normal, a.viewDir),
      ).normalize();

      normalVar.assign(viewNormal);
      viewDirVar.assign(viewPoint.negate().normalize());
      positionVar.assign(viewPoint);

      stock.colorNode = vec4(a.color, 1.0);
      stock.metalnessNode = a.metalness;
      stock.roughnessNode = a.roughness;
      stock.iorNode = a.ior;
      stock.specularColorNode = a.specularColor;
      stock.specularIntensityNode = a.specularIntensity;
      stock.opacityNode = a.alpha;

      // Set ONLY the enabled features' node inputs. The stock `use*` getters
      // test `this.<feature>Node !== null` (a positive numeric property may also
      // enable it), so a null keeps the model compiled without the feature even
      // though our per-hit values are always nodes.
      if (features.clearcoat) {
        stock.clearcoatNode = a.clearcoat;
        stock.clearcoatRoughnessNode = a.clearcoatRoughness;
      }
      if (features.sheen) {
        stock.sheenNode = a.sheen;
        stock.sheenRoughnessNode = a.sheenRoughness;
      }
      if (features.iridescence) {
        stock.iridescenceNode = a.iridescence;
        stock.iridescenceIORNode = a.iridescenceIOR;
        stock.iridescenceThicknessNode = a.iridescenceThickness;
      }
      if (features.retroreflection) {
        stock.retroreflectivityNode = a.retroreflectivity;
      }

      stock.setupDiffuseColor(builder);
      stock.setupVariants(builder);
      const lit = stock.setupLighting(builder) as unknown as Node<"vec3">;

      return vec4(lit, a.alpha);
    }, layout);

    return {
      shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4"> {
        const args: Record<string, Node<any>> = {
          point: inputs.point,
          normal: inputs.normal,
          viewDir: inputs.viewDir,
          color: values.color,
          metalness: values.metalness,
          roughness: values.roughness,
          alpha: values.alpha,
          ior: values.ior,
          specularColor: values.specularColor,
          specularIntensity: values.specularIntensity,
        };
        if (features.clearcoat) {
          args.clearcoat = values.clearcoat;
          args.clearcoatRoughness = values.clearcoatRoughness;
        }
        if (features.sheen) {
          args.sheen = values.sheen;
          args.sheenRoughness = values.sheenRoughness;
        }
        if (features.iridescence) {
          args.iridescence = values.iridescence;
          args.iridescenceIOR = values.iridescenceIOR;
          args.iridescenceThickness = values.iridescenceThickness;
        }
        if (features.retroreflection) {
          args.retroreflectivity = values.retroreflectivity;
        }
        const call = shadeFn(args as unknown as PhysicalShadeArgs);
        return overrideHitGeometry(call, {
          normal: normalVar,
          viewDir: viewDirVar,
          position: positionVar,
        });
      },
    };
  }

  select(
    front: SurfacePhysicalMaterialProperties,
    back: SurfacePhysicalMaterialProperties,
    isFront: Node<"bool">,
  ): ChannelValues {
    return {
      color: select(
        isFront,
        front.baseColor.rgb,
        back.baseColor.rgb,
      ) as Node<"vec3">,
      metalness: select(
        isFront,
        front.metalness,
        back.metalness,
      ) as Node<"float">,
      roughness: select(
        isFront,
        front.roughness,
        back.roughness,
      ) as Node<"float">,
      alpha: select(isFront, front.alpha, back.alpha) as Node<"float">,
      ior: select(isFront, front.ior, back.ior) as Node<"float">,
      specularColor: select(
        isFront,
        front.specularColor.rgb,
        back.specularColor.rgb,
      ) as Node<"vec3">,
      specularIntensity: select(
        isFront,
        front.specularIntensity,
        back.specularIntensity,
      ) as Node<"float">,
      clearcoat: select(
        isFront,
        front.clearcoat,
        back.clearcoat,
      ) as Node<"float">,
      clearcoatRoughness: select(
        isFront,
        front.clearcoatRoughness,
        back.clearcoatRoughness,
      ) as Node<"float">,
      sheen: select(isFront, front.sheen.rgb, back.sheen.rgb) as Node<"vec3">,
      sheenRoughness: select(
        isFront,
        front.sheenRoughness,
        back.sheenRoughness,
      ) as Node<"float">,
      iridescence: select(
        isFront,
        front.iridescence,
        back.iridescence,
      ) as Node<"float">,
      iridescenceIOR: select(
        isFront,
        front.iridescenceIOR,
        back.iridescenceIOR,
      ) as Node<"float">,
      iridescenceThickness: select(
        isFront,
        front.iridescenceThickness,
        back.iridescenceThickness,
      ) as Node<"float">,
      retroreflectivity: select(
        isFront,
        front.retroreflectivity,
        back.retroreflectivity,
      ) as Node<"float">,
    };
  }
}
