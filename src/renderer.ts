import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  WireframeGeometry,
} from "three";
import type { Material } from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { DEFAULT_LIGHTS, AMBIENT } from "./rt/shade";
import { CameraType } from "./rt/types";
import type { MaterialParams } from "./rt/material";
import { RendererBase, type RendererBaseDeps } from "./renderer-base";

export { CameraType };
export { AAMode, SSAA_SAMPLE_LEVEL_MAX } from "./types";

/** Async deps for {@link ScreenRenderer}: the shared base deps + scene content. */
export interface ScreenRendererDeps extends RendererBaseDeps {
  initialMaterial: Material;
  materialParams: MaterialParams;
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
 * background/visibility controls.
 */
export class ScreenRenderer extends RendererBase {
  mesh: Mesh<BoxGeometry, Material>;
  /** World-space marker spheres of the default light rig (gizmo handles). */
  readonly lightMarkers: Mesh[];
  /** The real directional rig feeding the stock lighting pipeline. */
  readonly lights: DirectionalLight[];
  /** Scene ambient fill (part of the stock lighting rig). */
  readonly ambient: AmbientLight;

  #container: HTMLElement;
  #proxyEdges: LineSegments;
  #clipEdges: LineSegments;
  #refMaterial: MeshStandardNodeMaterial;
  #reference: Mesh;
  #bgColor = new Color(0xffffff);
  #bgAlpha = 0;

  protected static async createAsyncDeps(
    container: HTMLElement,
    initialMaterial: Material,
    materialParams: MaterialParams,
    opts: { cameraType?: CameraType } = {},
  ): Promise<ScreenRendererDeps> {
    const base = await super.createAsyncDeps(container);
    return {
      ...base,
      cameraType: opts.cameraType,
      initialMaterial,
      materialParams,
    };
  }

  protected constructor(deps: ScreenRendererDeps) {
    super(deps);
    this.#container = deps.container;

    const mesh = new Mesh(new BoxGeometry(2, 2, 2), deps.initialMaterial);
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

    this.scene.add(this.camera);

    // The real directional rig that feeds the stock lighting pipeline
    // (lights() + PhysicalLightingModel). Direction = from light.position
    // toward the origin (target). The marker at index i sits at the same point
    // as lights[i].position, so the gizmo moves the marker and the light
    // together. Position/color are value-level — no shader rebuild.
    this.lights = DEFAULT_LIGHTS.map((spec) => {
      const light = new DirectionalLight(new Color(...spec.color));
      const len = Math.hypot(...spec.dir) || 1;
      light.position.set(
        (spec.dir[0] / len) * 1.6,
        (spec.dir[1] / len) * 1.6,
        (spec.dir[2] / len) * 1.6,
      );
      this.scene.add(light, light.target);
      return light;
    });
    this.ambient = new AmbientLight(new Color(...AMBIENT));
    this.scene.add(this.ambient);

    const markerGeo = new SphereGeometry(0.07, 16, 12);
    this.lightMarkers = DEFAULT_LIGHTS.map((light, index) => {
      const [r, g, b] = light.color;
      const marker = new Mesh(
        markerGeo,
        new MeshBasicMaterial({
          color: new Color(Math.min(r, 1), Math.min(g, 1), Math.min(b, 1)),
        }),
      );
      // share the light's position so the gizmo drives both
      marker.position.copy(this.lights[index].position);
      marker.visible = false;
      marker.userData.lightIndex = index;
      this.scene.add(marker);
      return marker;
    });

    // Reference mesh sphere for shading comparison: radius 1 = the unit-sphere
    // clip, so the ray-traced Ball preset (x^2+y^2+z^2-1 at matching zoom)
    // coincides with it. Lit by the SAME scene rig through the stock pipeline;
    // its color/metalness/roughness nodes are the raytracer's MaterialParams
    // uniforms, so material edits drive both in lockstep. Placed beside the
    // proxy box (main.ts shifts the box left) for side-by-side comparison.
    this.#refMaterial = new MeshStandardNodeMaterial();
    this.#refMaterial.colorNode = deps.materialParams.baseColor.rgb;
    this.#refMaterial.metalnessNode = deps.materialParams.metalness;
    this.#refMaterial.roughnessNode = deps.materialParams.roughness;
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
    this.camera.position.set(0.9779, 0.4235, 1.1935);
    this.camera.up.set(-0.1678, 0.9643, -0.2047);
    this.camera.lookAt(0, 0, 0);

    this.resize();
  }

  /**
   * Set the renderer background (clear color + alpha). Value-level: mutates
   * the renderer clear state only. Alpha < 1 blends with the page behind the
   * canvas (the canvas has alpha:true).
   */
  setBackground(color: string, alpha: number): void {
    this.#bgColor.set(color);
    this.#bgAlpha = Math.min(1, Math.max(0, alpha));
    this.renderer.setClearColor(this.#bgColor, this.#bgAlpha);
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
   * Bind the reference sphere to another surface's FRONT material uniforms
   * (color/metalness/roughness nodes swap; value-level — the mesh material is
   * recompiled once per swap by three's node cache, not per edit).
   */
  setReferenceMaterial(materialParams: MaterialParams): void {
    this.#refMaterial.colorNode = materialParams.baseColor.rgb;
    this.#refMaterial.metalnessNode = materialParams.metalness;
    this.#refMaterial.roughnessNode = materialParams.roughness;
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
    if (this.isOrthographic(this.camera)) {
      this.applyOrthoFrustum(this.camera, aspect);
    } else {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
  }

  protected reshapeForCapture(width: number, height: number): () => void {
    const camera = this.camera;
    const aspect = height > 0 ? width / height : 1;
    if (this.isOrthographic(camera)) {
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

/**
 * Create the app screen renderer. Thin wrapper over {@link ScreenRenderer}'s
 * deferred construction, kept for the existing call site.
 */
export async function createScreenRenderer(
  container: HTMLElement,
  initialMaterial: Material,
  materialParams: MaterialParams,
  opts: { cameraType?: CameraType } = {},
): Promise<ScreenRenderer> {
  return ScreenRenderer.create(
    container,
    initialMaterial,
    materialParams,
    opts,
  );
}
