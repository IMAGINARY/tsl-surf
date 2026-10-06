import {
  AmbientLight,
  BoxGeometry,
  Color,
  ConeGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PointLight,
  RectAreaLight,
  SphereGeometry,
  Vector3,
  WireframeGeometry,
} from "three";
import type { BufferGeometry, Material } from "three";
import {
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshPhongNodeMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  MeshToonNodeMaterial,
  RectAreaLightNode,
} from "three/webgpu";
import { RectAreaLightTexturesLib } from "three/addons/lights/RectAreaLightTexturesLib.js";
import { SurfaceMaterialProperties } from "./rt/material";
import type { SurfaceModelKind } from "./rt/shading/model";
import {
  NO_PHYSICAL_FEATURES,
  physicalFeatureEnabled,
  type PhysicalFeatures,
} from "./rt/shading/physical";
import { deriveChannels, type StockNodeMaterial } from "./rt/shading/base";
import { CameraType } from "./rt/types";
import { RendererBase, type RendererBaseDeps } from "./renderer-base";

export { CameraType };
export {
  AAMode,
  SSAA_SAMPLE_LEVEL_CAPTURE,
  SSAA_SAMPLE_LEVEL_MAX,
  toSSAALevel,
} from "./types";
export type {
  AAOptions,
  CaptureFailure,
  CaptureResult,
  SSAALevel,
} from "./types";

/** The stock node material families the reference sphere can use. */
type ReferenceNodeMaterial =
  | MeshBasicNodeMaterial
  | MeshLambertNodeMaterial
  | MeshPhongNodeMaterial
  | MeshToonNodeMaterial
  | MeshStandardNodeMaterial
  | MeshPhysicalNodeMaterial;

/**
 * One stock node material per lighting model, matching the backend's family so
 * the side-by-side comparison stays valid. Physical's optional features stay
 * at their defaults (off), mirroring `PhysicalBackend`.
 */
function createReferenceMaterial(
  kind: SurfaceModelKind,
): ReferenceNodeMaterial {
  switch (kind) {
    case "basic":
      return new MeshBasicNodeMaterial();
    case "lambert":
      return new MeshLambertNodeMaterial();
    case "phong":
      return new MeshPhongNodeMaterial();
    case "toon":
      return new MeshToonNodeMaterial();
    case "physical":
      return new MeshPhysicalNodeMaterial();
    case "standard":
      return new MeshStandardNodeMaterial();
  }
}

/**
 * Bind the reference sphere's stock material to a surface's FRONT material set.
 * The stock family must match the selected model (see
 * {@link createReferenceMaterial}); the node inputs are the channels the
 * matching backend derives from the same material property class, so material
 * edits drive both in lockstep. For Physical the enabled `features` select the
 * same optional feature channels. The sphere is an ordinary lit mesh, so no
 * geometry overrides.
 */
function applyReferenceMaterial(
  target: ReferenceNodeMaterial,
  material: SurfaceMaterialProperties,
  features: PhysicalFeatures,
): void {
  const channels = deriveChannels(
    () => material,
    (key) => physicalFeatureEnabled(key, features),
  );
  for (const c of channels) {
    c.assign(target as unknown as StockNodeMaterial, c.source(material));
  }
}

// WebGPURenderer needs the LTC BRDF approximation tables registered before any
// RectAreaLightNode is built (the WebGLRenderer does this itself via
// RectAreaLightUniformsLib; the node path does not). Without it the rect-area
// light's setupDirectRectArea dereferences a null LTC lib.
RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

/** The light types the default rig may instantiate. */
export type LightKind = "directional" | "point" | "rectArea";

/** Any light the default rig can own. */
export type SceneLight = DirectionalLight | PointLight | RectAreaLight;

/** Rig lights sit this far from the origin along their `dir` vector. */
const LIGHT_DISTANCE = 1.6;

/**
 * A light defined in world space (direction points toward the light). `dir`
 * is normalized and scaled to `LIGHT_DISTANCE` for the light's position.
 * Per-kind extras: point lights read `distance`/`decay`; rect-area lights read
 * `width`/`height`. `intensity` is the light's own intensity (default 1); the
 * color tuple is the linear HDR color.
 */
export interface LightProperties {
  kind: LightKind;
  dir: [number, number, number];
  color: [number, number, number];
  intensity?: number;
  /** PointLight range (0 = infinite). */
  distance?: number;
  /** PointLight falloff exponent (2 = inverse-square). */
  decay?: number;
  /** RectAreaLight emitting-rectangle size. */
  width?: number;
  height?: number;
}

/**
 * Default three-point rig, expressed in world space. The renderer turns each
 * entry into a real light of its `kind` (direction = position → origin); the
 * gizmo in main.ts moves them (value-level change, no rebuild). The key is a
 * soft rect-area light, the fill a point light with inverse-square falloff,
 * the rim a hard directional. Plain tuples, not `Vector3`/`Color`: this is a
 * serializable config literal, materialized into Three objects at the
 * renderer boundary.
 */
export const DEFAULT_LIGHTS: LightProperties[] = [
  {
    kind: "rectArea",
    dir: [-0.55, 0.75, -0.45],
    color: [1.9, 1.75, 1.5],
    intensity: 3,
    width: 1.1,
    height: 1.1,
  }, // key (warm softbox, front-upper-left)
  {
    kind: "point",
    dir: [0.7, 0.1, -0.55],
    color: [0.22, 0.28, 0.45],
    intensity: 3,
    distance: 0,
    decay: 2,
  }, // fill (dim cool, inverse-square)
  { kind: "directional", dir: [0.15, 0.55, 0.9], color: [0.9, 0.95, 1.2] }, // rim (hard, high-behind)
];

export const AMBIENT: [number, number, number] = [0.05, 0.055, 0.07];

/** Async deps for {@link ScreenRenderer}: the shared base deps + scene content. */
export interface ScreenRendererDeps {
  initialMaterial: Material;
  referenceMaterial: SurfaceMaterialProperties;
  referenceModel: SurfaceModelKind;
  features: PhysicalFeatures;
}

/**
 * Bounding-box renderer for the app. A unit-ish box (side 2, centered at the
 * origin) proxies the surface: the ray tracer runs per fragment in the box's
 * local space, so transforming the box transforms the surface. The scene
 * camera is live — a PerspectiveCamera driven by TrackballControls — and the
 * fragment shader derives rays from the camera/position built-ins.
 *
 * On top of {@link RendererBase} it adds the app scene content (box mesh,
 * proxy/clip overlays, light markers, reference sphere) and the app-only
 * visibility controls.
 */
export class ScreenRenderer extends RendererBase {
  mesh: Mesh<BoxGeometry, Material>;
  /** World-space marker spheres/slabs of the default light rig (gizmo handles). */
  readonly lightMarkers: Mesh[];
  /** The real mixed light rig feeding the stock lighting pipeline. */
  readonly lights: SceneLight[];
  /** Scene ambient fill (part of the stock lighting rig). */
  readonly ambient: AmbientLight;

  #container: HTMLElement;
  #proxyEdges: LineSegments;
  #clipEdges: LineSegments;
  #refMaterial: ReferenceNodeMaterial;
  #refMaterialProps: SurfaceMaterialProperties;
  #features: PhysicalFeatures;
  #reference: Mesh;

  protected static async prepareScreenRendererDeps(
    container: HTMLElement,
    initialMaterial: Material,
    referenceMaterial: SurfaceMaterialProperties,
    referenceModel: SurfaceModelKind,
    features: PhysicalFeatures = NO_PHYSICAL_FEATURES,
  ): Promise<{ deps: ScreenRendererDeps; superDeps: RendererBaseDeps }> {
    const superDeps = await super.prepareRendererBaseDeps(container);
    const deps: ScreenRendererDeps = {
      initialMaterial,
      referenceMaterial,
      referenceModel,
      features,
    };
    return { deps, superDeps };
  }

  protected constructor(deps: ScreenRendererDeps, superDeps: RendererBaseDeps) {
    super(superDeps);
    this.#container = superDeps.container;

    const mesh = new Mesh(new BoxGeometry(2, 2, 2), deps.initialMaterial);
    // The proxy box has no meaningful normals: the ray tracer overrides every
    // geometry global it reads, and a real `normal` attribute makes stock
    // materials add their screen-space "geometry roughness" (specular AA) term,
    // whose derivatives are undefined inside the non-uniform DFS loop.
    mesh.geometry.deleteAttribute("normal");
    this.mesh = mesh;
    this.scene.add(mesh);

    // Edge outline of the proxy box, shown on demand. Added as a child of the
    // surface mesh so it inherits any future box transform.
    this.#proxyEdges = new LineSegments(
      new EdgesGeometry(mesh.geometry),
      new LineBasicMaterial({ color: 0x8888aa }),
    );
    this.#proxyEdges.visible = false;
    mesh.add(this.#proxyEdges);

    // Wireframe of the unit-sphere clip (|r| = 1 in box-local space, see
    // rt/clip.ts). Also a child of the mesh → box-local coords.
    // Depth-correct: the surface writes hit depth, so lines in front occlude.
    this.#clipEdges = new LineSegments(
      new WireframeGeometry(new SphereGeometry(1, 24, 16)),
      new LineBasicMaterial({ color: 0x88aa88 }),
    );
    this.#clipEdges.visible = false;
    mesh.add(this.#clipEdges);

    this.scene.add(this.getCamera());

    // The real mixed rig that feeds the stock lighting pipeline (lights() +
    // PhysicalLightingModel). One light per default-rig entry, of the entry's
    // `kind`; position = normalized `dir` × LIGHT_DISTANCE, aimed at the origin
    // (directional/rect-area). The marker at index i sits at the same point
    // (and, for rect-area, orientation) as lights[i], so the gizmo moves them
    // together. Position/color/intensity are value-level — mutating them never
    // rebuilds the shader; the light set and kinds are structural (build-time).
    this.lights = DEFAULT_LIGHTS.map((light) => {
      const color = new Color(...light.color);
      const intensity = light.intensity ?? 1;
      const l = Math.hypot(...light.dir) || 1;
      const position = new Vector3(
        (light.dir[0] / l) * LIGHT_DISTANCE,
        (light.dir[1] / l) * LIGHT_DISTANCE,
        (light.dir[2] / l) * LIGHT_DISTANCE,
      );
      switch (light.kind) {
        case "point": {
          const pl = new PointLight(
            color,
            intensity,
            light.distance ?? 0,
            light.decay ?? 2,
          );
          pl.position.copy(position);
          this.scene.add(pl);
          return pl;
        }
        case "rectArea": {
          const rl = new RectAreaLight(
            color,
            intensity,
            light.width ?? 1,
            light.height ?? 1,
          );
          rl.position.copy(position);
          rl.lookAt(0, 0, 0);
          this.scene.add(rl);
          return rl;
        }
        default: {
          const dl = new DirectionalLight(color, intensity);
          dl.position.copy(position);
          // Orient so the light's local -Z (its travel direction) points at the
          // origin, matching the initial `target`; the gizmo's rotate mode later
          // rewrites `target` from this quaternion (see main.ts).
          dl.lookAt(0, 0, 0);
          this.scene.add(dl, dl.target);
          return dl;
        }
      }
    });

    // Ambient/hemispheric fill so unlit sides are not pure black. A real light
    // so the stock lighting model picks it up (value-level like the rest).
    this.ambient = new AmbientLight(new Color(...AMBIENT));
    this.scene.add(this.ambient);

    const markerGeo = new SphereGeometry(0.07, 16, 12);
    this.lightMarkers = DEFAULT_LIGHTS.map((light, index) => {
      const [r, g, b] = light.color;
      const material = new MeshBasicMaterial({
        color: new Color(Math.min(r, 1), Math.min(g, 1), Math.min(b, 1)),
      });
      // Rect-area markers are oriented slabs matching the emitting rectangle,
      // and directional markers are arrow cones whose apex is the travel
      // direction (-Z); both give the rotate gizmo a visible frame. Point
      // markers are directionless spheres.
      let geometry: BufferGeometry = markerGeo;
      if (light.kind === "rectArea") {
        geometry = new BoxGeometry(light.width ?? 1, light.height ?? 1, 0.02);
        material.side = DoubleSide;
        material.transparent = true;
        material.opacity = 0.55;
      } else if (light.kind === "directional") {
        geometry = new ConeGeometry(0.06, 0.18, 12);
        geometry.rotateX(-Math.PI / 2); // apex along -Z = travel direction
      }
      const marker = new Mesh(geometry, material);
      // share the light's transform so the gizmo drives both
      marker.position.copy(this.lights[index].position);
      if (light.kind !== "point")
        marker.quaternion.copy(this.lights[index].quaternion);
      marker.visible = false;
      marker.userData.lightIndex = index;
      marker.userData.lightKind = light.kind;
      this.scene.add(marker);
      return marker;
    });

    // Reference mesh sphere for shading comparison: radius 1 = the unit-sphere
    // clip, so the ray-traced Ball preset (x^2+y^2+z^2-1 at matching zoom)
    // coincides with it. Lit by the SAME scene rig through the stock pipeline;
    // its stock material matches the selected lighting model and its node inputs
    // are the raytracer's front material properties, so material edits drive both
    // in lockstep. Placed beside the proxy box (main.ts shifts the box left) for
    // side-by-side comparison.
    this.#refMaterialProps = deps.referenceMaterial;
    this.#features = deps.features;
    this.#refMaterial = createReferenceMaterial(deps.referenceModel);
    applyReferenceMaterial(
      this.#refMaterial,
      this.#refMaterialProps,
      this.#features,
    );
    this.#reference = new Mesh(
      new SphereGeometry(1, 96, 64),
      this.#refMaterial,
    );
    this.#reference.position.set(1.4, 0, 0);
    this.#reference.visible = false;
    this.scene.add(this.#reference);

    // Default view tuned for the Barth sextic default surface: close dolly
    // (distance ~1.6) with the camera rolled so three cone mouths read at
    // ~top/left/right, echoing the classic SUFER Barth screenshot. Up must be
    // perpendicular to the view direction or TrackballControls re-rolls on the
    // first drag.
    this.getCamera().position.set(0.9779, 0.4235, 1.1935);
    this.getCamera().up.set(-0.1678, 0.9643, -0.2047);
    this.getCamera().lookAt(0, 0, 0);

    this.resize();
  }

  static async createScreenRenderer(
    ...args: Parameters<(typeof ScreenRenderer)["prepareScreenRendererDeps"]>
  ): Promise<ScreenRenderer> {
    const { deps, superDeps } = await this.prepareScreenRendererDeps(...args);
    return new ScreenRenderer(deps, superDeps);
  }

  setMaterial(material: Material): void {
    this.mesh.material = material;
  }

  setProxyVisible(visible: boolean): void {
    this.#proxyEdges.visible = visible;
  }

  setClipVisible(visible: boolean): void {
    this.#clipEdges.visible = visible;
  }

  /** Show/hide the reference mesh sphere (side-by-side comparison). */
  setReferenceVisible(visible: boolean): void {
    this.#reference.visible = visible;
  }

  /**
   * Swap the reference sphere's stock material to match a lighting model
   * (value-level: the mesh material is replaced and recompiled once).
   */
  setReferenceModel(kind: SurfaceModelKind): void {
    const next = createReferenceMaterial(kind);
    this.#reference.material = next;
    this.#refMaterial.dispose();
    this.#refMaterial = next;
    applyReferenceMaterial(next, this.#refMaterialProps, this.#features);
    next.needsUpdate = true;
  }

  /**
   * Bind the reference sphere to another surface's FRONT material uniforms
   * (color/metalness/roughness nodes swap; value-level — the mesh material
   * is recompiled once per swap by three's node cache, not per edit).
   */
  setReferenceMaterial(material: SurfaceMaterialProperties): void {
    this.#refMaterialProps = material;
    applyReferenceMaterial(this.#refMaterial, material, this.#features);
    this.#refMaterial.needsUpdate = true;
  }

  /**
   * Update the compiled-in physical feature set and re-apply it to the
   * reference sphere's stock material (structural for the mesh only: it
   * recompiles the material once).
   */
  setReferenceFeatures(features: PhysicalFeatures): void {
    this.#features = features;
    applyReferenceMaterial(this.#refMaterial, this.#refMaterialProps, features);
    this.#refMaterial.needsUpdate = true;
  }

  /** Show/hide the marker of light `index` in the default rig. */
  setLightVisible(index: number, visible: boolean): void {
    const marker = this.lightMarkers[index];
    if (marker) marker.visible = visible;
  }

  /** Fit the camera + renderer to the container's current size. */
  resize(): void {
    const w = this.#container.clientWidth;
    const h = this.#container.clientHeight;
    this.renderer.setSize(w, h, false);
    const aspect = h > 0 ? w / h : 1;
    const camera = this.getCamera();
    if (camera instanceof OrthographicCamera) {
      const halfHeight = aspect >= 1 ? 1 : 1 / aspect;
      const halfWidth = halfHeight * aspect;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.zoom = 1;
      camera.updateProjectionMatrix();
    } else {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
  }

  protected reshapeForCapture(width: number, height: number): () => void {
    const camera = this.getCamera();
    const aspect = height > 0 ? width / height : 1;
    if (camera instanceof OrthographicCamera) {
      const prev = {
        left: camera.left,
        right: camera.right,
        top: camera.top,
        bottom: camera.bottom,
        zoom: camera.zoom,
      };
      camera.left = -1;
      camera.right = 1;
      camera.top = 1;
      camera.bottom = -1;
      camera.zoom = 1;
      camera.updateProjectionMatrix();
      return () => {
        camera.left = prev.left;
        camera.right = prev.right;
        camera.top = prev.top;
        camera.bottom = prev.bottom;
        camera.zoom = prev.zoom;
        camera.updateProjectionMatrix();
      };
    }
    const prevAspect = camera.aspect;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    return () => {
      camera.aspect = prevAspect;
      camera.updateProjectionMatrix();
    };
  }
}
