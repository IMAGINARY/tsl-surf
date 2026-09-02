import {
  Scene,
  PerspectiveCamera,
  Mesh,
  MeshBasicMaterial,
  BoxGeometry,
  SphereGeometry,
  EdgesGeometry,
  WireframeGeometry,
  LineSegments,
  LineBasicMaterial,
  Color,
  Vector2,
  Matrix4,
  DirectionalLight,
  AmbientLight,
} from "three";
import type { Material } from "three";
import { MeshStandardNodeMaterial, WebGPURenderer } from "three/webgpu";
import { DEFAULT_LIGHTS, AMBIENT } from "./rt/lights";
import type { MaterialParams } from "./rt/material";

export interface ScreenRenderer {
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  mesh: Mesh<BoxGeometry, Material>;
  setMaterial(material: Material): void;
  setProxyVisible(visible: boolean): void;
  setClipVisible(visible: boolean): void;
  /** Show/hide the reference mesh sphere (side-by-side comparison). */
  setReferenceVisible(visible: boolean): void;
  /** Show/hide the marker of light `index` in the default rig. */
  setLightVisible(index: number, visible: boolean): void;
  /** World-space marker spheres of the default light rig (gizmo handles). */
  readonly lightMarkers: Mesh[];
  /** The real directional rig feeding the stock lighting pipeline. */
  readonly lights: DirectionalLight[];
  /** Scene ambient fill (part of the stock lighting rig). */
  readonly ambient: AmbientLight;
  resize(): void;
  capturePng(width: number, height: number): Promise<Blob>;
}

/** fov matching the old pinhole model: ray dir (px,py,1), px,py ∈ [-1,1]. */
const FOV = 90;

/**
 * Bounding-box renderer. A unit-ish box (side 2, centered at the origin)
 * proxies the surface: the ray tracer runs per fragment in the box's local
 * space, so transforming the box transforms the surface. The scene camera is
 * live — a PerspectiveCamera driven by TrackballControls — and the fragment
 * shader derives rays from the camera/position built-ins.
 */
export async function createScreenRenderer(
  container: HTMLElement,
  initialMaterial: Material,
  materialParams: MaterialParams,
): Promise<ScreenRenderer> {
  const renderer = new WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(new Color(0x101014), 1);
  container.appendChild(renderer.domElement);
  await renderer.init();

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.01, 100);
  // Match the old default view: rays were rotated by M about the eye at
  // distance 2.2; equivalently the camera sits at M·(0,0,-2.2) looking at
  // the origin with up = M·(0,1,0).
  const M = new Matrix4().set(
    0.3513,
    -0.4908,
    -0.7973,
    0,
    -0.8171,
    -0.5765,
    -0.0051,
    0,
    -0.4571,
    0.6533,
    -0.6036,
    0,
    0,
    0,
    0,
    1,
  );
  camera.position.set(0, 0, -2.2).applyMatrix4(M);
  camera.up.set(0, 1, 0).applyMatrix4(M);
  camera.lookAt(0, 0, 0);

  const mesh = new Mesh(new BoxGeometry(2, 2, 2), initialMaterial);
  scene.add(mesh);

  // Edge outline of the proxy box, shown on demand. Added as a child of the
  // surface mesh so it inherits any future box transform.
  const proxyEdges = new LineSegments(
    new EdgesGeometry(mesh.geometry),
    new LineBasicMaterial({ color: 0x8888aa }),
  );
  proxyEdges.visible = false;
  mesh.add(proxyEdges);

  // Wireframe of the unit-sphere clip (|r| = 1 in box-local space, see
  // rt/clip.ts). Also a child of the mesh → box-local coords.
  // Depth-correct: the surface writes hit depth, so lines in front occlude.
  const clipEdges = new LineSegments(
    new WireframeGeometry(new SphereGeometry(1, 24, 16)),
    new LineBasicMaterial({ color: 0x88aa88 }),
  );
  clipEdges.visible = false;
  mesh.add(clipEdges);

  // Markers for the world-space directional rig (see rt/lights.ts).
  // Parented to the scene; their normalized position IS the light direction,
  // so they double as handles for the TransformControls gizmo in main.ts.
  // Unlit basic material: these are indicators/handles, not lit geometry.
  scene.add(camera);

  // The real directional rig that feeds the stock lighting pipeline
  // (lights() + PhysicalLightingModel). One DirectionalLight per default-rig
  // entry; direction = from light.position toward the origin (target). The
  // marker at index i sits at the same point as lights[i].position, so the
  // gizmo moves the marker and the light together. Position/color are
  // value-level — mutating them never rebuilds the shader.
  const lights = DEFAULT_LIGHTS.map((light) => {
    const dl = new DirectionalLight(new Color(...light.color));
    const l = Math.hypot(...light.dir) || 1;
    dl.position.set(
      (light.dir[0] / l) * 1.6,
      (light.dir[1] / l) * 1.6,
      (light.dir[2] / l) * 1.6,
    );
    scene.add(dl);
    scene.add(dl.target);
    return dl;
  });

  // Ambient/hemispheric fill so unlit sides are not pure black. A real light
  // so the stock lighting model picks it up (value-level like the rest).
  const ambient = new AmbientLight(new Color(...AMBIENT));
  scene.add(ambient);

  const markerGeo = new SphereGeometry(0.07, 16, 12);
  const lightMarkers = DEFAULT_LIGHTS.map((light, index) => {
    const [r, g, b] = light.color;
    const marker = new Mesh(
      markerGeo,
      new MeshBasicMaterial({
        color: new Color(Math.min(r, 1), Math.min(g, 1), Math.min(b, 1)),
      }),
    );
    // share the light's position so the gizmo drives both
    marker.position.copy(lights[index].position);
    marker.visible = false;
    marker.userData.lightIndex = index;
    scene.add(marker);
    return marker;
  });

  // Reference mesh sphere for shading comparison: radius 1 = the unit-sphere
  // clip, so the ray-traced Ball preset (x^2+y^2+z^2-1 at matching zoom)
  // coincides with it. Lit by the SAME scene rig through the stock pipeline;
  // its color/metalness/roughness nodes are the raytracer's MaterialParams
  // uniforms, so material edits drive both in lockstep. Placed beside the
  // proxy box (main.ts shifts the box left) for side-by-side comparison.
  const refMaterial = new MeshStandardNodeMaterial();
  refMaterial.colorNode = materialParams.baseColor.rgb;
  refMaterial.metalnessNode = materialParams.metalness;
  refMaterial.roughnessNode = materialParams.roughness;
  const reference = new Mesh(new SphereGeometry(1, 96, 64), refMaterial);
  reference.position.set(1.4, 0, 0);
  reference.visible = false;
  scene.add(reference);

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = h > 0 ? w / h : 1;
    camera.updateProjectionMatrix();
  };
  resize();

  const capturePng = async (width: number, height: number): Promise<Blob> => {
    // resize & reshape
    const origSize = new Vector2();
    renderer.getSize(origSize);
    const origPixelRatio = renderer.getPixelRatio();
    renderer.setDrawingBufferSize(width, height, 1);
    camera.aspect = height > 0 ? width / height : 1;
    camera.updateProjectionMatrix();

    // render desired size (synchronous)
    renderer.render(scene, camera);

    return new Promise((resolve, reject) => {
      // grab image data
      renderer.domElement.toBlob((blob) => {
        console.log(blob);
        if (blob) resolve(blob);
        else reject(new Error("Failed to capture PNG"));
      }, "image/png");

      // undo resize & reshape
      renderer.setDrawingBufferSize(
        origSize.width,
        origSize.height,
        origPixelRatio,
      );
      camera.aspect =
        origSize.height > 0 ? origSize.width / origSize.height : 1;
      camera.updateProjectionMatrix();

      // render original size to screen (synchronous, no flicker)
      renderer.render(scene, camera);
    });
  };

  return {
    renderer,
    scene,
    camera,
    mesh,
    lightMarkers,
    lights,
    ambient,
    setMaterial(material: Material) {
      mesh.material = material;
    },
    setProxyVisible(visible: boolean) {
      proxyEdges.visible = visible;
    },
    setClipVisible(visible: boolean) {
      clipEdges.visible = visible;
    },
    setReferenceVisible(visible: boolean) {
      reference.visible = visible;
    },
    setLightVisible(index: number, visible: boolean) {
      const marker = lightMarkers[index];
      if (marker) marker.visible = visible;
    },
    resize,
    capturePng,
  };
}
