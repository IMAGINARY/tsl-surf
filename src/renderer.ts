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
  OrthographicCamera,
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

/** Async deps for {@link ScreenRenderer}: the shared base deps + scene content. */
export interface ScreenRendererDeps {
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

  protected static async prepareScreenRendererDeps(
    container: HTMLElement,
    initialMaterial: Material,
    materialParams: MaterialParams,
  ): Promise<{ deps: ScreenRendererDeps; superDeps: RendererBaseDeps }> {
    const superDeps = await super.prepareRendererBaseDeps(container);
    const deps: ScreenRendererDeps = {
      initialMaterial,
      materialParams,
    };
    return { deps, superDeps };
  }

  protected constructor(deps: ScreenRendererDeps, superDeps: RendererBaseDeps) {
    super(superDeps);
    this.#container = superDeps.container;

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

    this.scene.add(this.getCamera());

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
