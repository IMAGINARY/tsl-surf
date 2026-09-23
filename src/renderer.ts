import {
  Scene,
  PerspectiveCamera,
  OrthographicCamera,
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
  DirectionalLight,
  AmbientLight,
} from "three";
import type { Material } from "three";
import {
  MeshStandardNodeMaterial,
  WebGPURenderer,
  RenderPipeline,
  type Node,
} from "three/webgpu";
import { pass, renderOutput } from "three/tsl";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ssaaPass } from "three/addons/tsl/display/SSAAPassNode.js";
import { DEFAULT_LIGHTS, AMBIENT } from "./rt/shade";
import { CameraType } from "./rt/types";
import type { MaterialParams } from "./rt/material";

export { CameraType };

/**
 * AA modes for the screen pipeline chains (`aaChains` below): `off` = raw
 * pass-through. One chain per mode; `setAA` hot-swaps the pipeline's
 * outputNode.
 */
export enum AAMode {
  off = "off",
  fxaa = "fxaa",
  ssaa = "ssaa",
}
/** Initial interactive SSAA sample level; 2^level samples per frame. */
const SSAA_SAMPLE_LEVEL_DEFAULT = 2;
/** SSAA sample level for PNG capture (2^4 = 16 samples). */
const SSAA_SAMPLE_LEVEL_CAPTURE = 4;
/**
 * three's SSAAPassNode has no 64-offset jitter table — sampleLevel clamps
 * to 5 (32 samples, see its `_JitterVectors[min(sampleLevel, 5)]`). The UI
 * slider range must respect this.
 */
export const SSAA_SAMPLE_LEVEL_MAX = 5;

export interface ScreenRenderer {
  renderer: WebGPURenderer;
  /** The render pipeline driving all on-screen output — loop/capture must call `renderPipeline.render()`, never `renderer.render()`. */
  renderPipeline: RenderPipeline;
  scene: Scene;
  /** The current scene camera (changes when {@link setCamera} is called). */
  readonly camera: PerspectiveCamera | OrthographicCamera;
  /** Replace the scene camera and rebuild the AA chains that bind it. */
  setCamera(camera: PerspectiveCamera | OrthographicCamera): void;
  mesh: Mesh<BoxGeometry, Material>;
  /** Swap the AA output chain (value-level: pipeline outputNode assignment only). */
  setAA(mode: AAMode): void;
  /**
   * Set the interactive SSAA sample level (2^level samples per frame,
   * clamped to [0, SSAA_SAMPLE_LEVEL_MAX]). Value-level: sampleLevel is
   * read per render in updateBefore, so no rebuild and no pipeline swap.
   */
  setSSAASampleLevel(level: number): void;
  /**
   * Set the renderer background (clear color + alpha). Value-level:
   * mutates the renderer clear state only. Alpha < 1 blends with the
   * page behind the canvas (the canvas has alpha:true).
   */
  setBackground(color: string, alpha: number): void;
  setMaterial(material: Material): void;
  setProxyVisible(visible: boolean): void;
  setClipVisible(visible: boolean): void;
  /** Show/hide the reference mesh sphere (side-by-side comparison). */
  setReferenceVisible(visible: boolean): void;
  /**
   * Bind the reference sphere to another surface's FRONT material uniforms
   * (color/metalness/roughness nodes swap; value-level — the mesh material
   * is recompiled once per swap by three's node cache, not per edit).
   */
  setReferenceMaterial(materialParams: MaterialParams): void;
  /** Show/hide the marker of light `index` in the default rig. */
  setLightVisible(index: number, visible: boolean): void;
  /** World-space marker spheres of the default light rig (gizmo handles). */
  readonly lightMarkers: Mesh[];
  /** The real directional rig feeding the stock lighting pipeline. */
  readonly lights: DirectionalLight[];
  /** Scene ambient fill (part of the stock lighting rig). */
  readonly ambient: AmbientLight;
  resize(): void;
  capturePng(
    width: number,
    height: number,
    opts?: { ssaaLevel?: number },
  ): Promise<Blob>;
}

/** fov matching the old pinhole model: ray dir (px,py,1), px,py ∈ [-1,1]. */
const FOV = 90;

/** Narrow a screen camera to its orthographic form (the flags differ per class). */
function isOrthographic(
  camera: PerspectiveCamera | OrthographicCamera,
): camera is OrthographicCamera {
  return (camera as OrthographicCamera).isOrthographicCamera === true;
}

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
  opts: { cameraType?: CameraType } = {},
): Promise<ScreenRenderer> {
  // antialias:false — MSAA only smooths triangle edges, never the ray-traced
  // surface (procedural, computed per fragment), and its 4× sample count
  // conflicts with SSAAPassNode's internal depth copy (WebGPU forbids
  // 1×→4× texture copies). AA is handled by the RenderPipeline below; the
  // line overlays/markers render into the same pass and get AA'd with it.
  // Make canvas transparent so HTML background shows through. Pass alpha:true
  // so the GPU canvas uses an alpha channel; clear color alpha set to 0 below.
  const renderer = new WebGPURenderer({ antialias: false, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  // Clear color/alpha driven by the UI background controls (default:
  // transparent so the page's CSS background shows through the canvas).
  const bgColor = new Color(0xffffff);
  let bgAlpha = 0;
  renderer.setClearColor(bgColor, bgAlpha);
  container.appendChild(renderer.domElement);
  // Ensure DOM canvas element is visually transparent too
  renderer.domElement.style.background = "transparent";
  await renderer.init();

  const scene = new Scene();
  let camera: PerspectiveCamera | OrthographicCamera =
    opts.cameraType === CameraType.orthographic
      ? new OrthographicCamera(-1, 1, 1, -1, 0.01, 100)
      : new PerspectiveCamera(FOV, 1, 0.01, 100);
  // Default view tuned for the Barth sextic default surface: close dolly
  // (distance ~1.6, was 2.2 matching the old pinhole model) with the camera
  // rolled so three cone mouths read at ~top/left/right, echoing the classic
  // SUFER Barth screenshot. Up must be perpendicular to the view direction
  // or TrackballControls re-rolls on the first drag.
  camera.position.set(0.9779, 0.4235, 1.1935);
  camera.up.set(-0.1678, 0.9643, -0.2047);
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

  // Markers for the world-space directional rig (see rt/shade.ts).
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

  // --- AA pipeline ---
  // One RenderPipeline, three prebuilt output chains hot-swapped via
  // outputNode (value-level; each chain compiles its own quad program once,
  // then caches). All chains end in `renderOutput` (tone mapping + sRGB).
  //   ssaa: several jittered scene renders accumulated
  //         synchronously inside one renderPipeline.render()
  //   off:  raw pass-through.
  // TRAA would slot in here as a fourth chain (needs depth + velocity
  // wiring); deferred — see AGENTS.md.
  const renderPipeline = new RenderPipeline(renderer);
  renderPipeline.outputColorTransform = false;
  // Chains are rebuilt whenever the camera object changes (pass()/ssaaPass()
  // bind the camera at construction).
  let scenePass: ReturnType<typeof pass>;
  let ssaaNode: ReturnType<typeof ssaaPass>;
  let aaChains: Record<AAMode, Node>;
  let aaMode: AAMode = AAMode.fxaa;
  let ssaaLevel = SSAA_SAMPLE_LEVEL_DEFAULT;

  const rebuildChains = () => {
    scenePass = pass(scene, camera);
    ssaaNode = ssaaPass(scene, camera);
    ssaaNode.sampleLevel = ssaaLevel;
    // HalfFloatType accumulation target (PassNode) makes the "unbiased"
    // rounding trick a no-op in practice, and its unequal per-sample weights
    // visibly fatten sub-pixel highlights. Equal weights keep them tight.
    ssaaNode.unbiased = false;
    aaChains = {
      [AAMode.off]: renderOutput(scenePass),
      [AAMode.fxaa]: fxaa(renderOutput(scenePass)),
      [AAMode.ssaa]: renderOutput(ssaaNode),
    };
    renderPipeline.outputNode = aaChains[aaMode];
    renderPipeline.needsUpdate = true;
  };
  rebuildChains();

  const setAA = (mode: AAMode) => {
    if (mode === aaMode) return;
    aaMode = mode;
    renderPipeline.outputNode = aaChains[mode];
    renderPipeline.needsUpdate = true;
  };
  // Interactive SSAA quality, adjustable from the UI (value-level).
  const setSSAASampleLevel = (level: number) => {
    ssaaLevel = Math.min(SSAA_SAMPLE_LEVEL_MAX, Math.max(0, Math.round(level)));
    ssaaNode.sampleLevel = ssaaLevel;
  };

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h, false);
    const aspect = h > 0 ? w / h : 1;
    if (isOrthographic(camera)) {
      // Fit the unit-sphere clip: touch the tighter axis. Landscape → top/
      // bottom, portrait → left/right.
      const halfHeight = aspect >= 1 ? 1 : 1 / aspect;
      const halfWidth = halfHeight * aspect;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.zoom = 1;
    } else {
      camera.aspect = aspect;
    }
    camera.updateProjectionMatrix();
  };
  resize();

  /** Replace the scene camera and rebuild the AA chains that bind it. */
  const setCamera = (next: PerspectiveCamera | OrthographicCamera) => {
    camera = next;
    rebuildChains();
    resize();
  };

  const capturePng = async (
    width: number,
    height: number,
    opts?: { ssaaLevel?: number },
  ): Promise<Blob> => {
    // resize & reshape
    const origSize = new Vector2();
    renderer.getSize(origSize);
    const origPixelRatio = renderer.getPixelRatio();
    const origOrtho = isOrthographic(camera)
      ? {
          left: camera.left,
          right: camera.right,
          top: camera.top,
          bottom: camera.bottom,
          zoom: camera.zoom,
        }
      : null;
    renderer.setDrawingBufferSize(width, height, 1);
    if (isOrthographic(camera)) {
      camera.left = -1;
      camera.right = 1;
      camera.top = 1;
      camera.bottom = -1;
      camera.zoom = 1;
    } else {
      camera.aspect = height > 0 ? width / height : 1;
    }
    camera.updateProjectionMatrix();

    // capture with requested SSAA quality (opts.ssaaLevel) or default
    // capture level. Temporarily set ssaaNode.sampleLevel and switch to the
    // SSAA chain, then restore previous mode/level after grab.
    const prevMode = aaMode;
    const requestedLevel =
      opts && typeof opts.ssaaLevel === "number"
        ? Math.min(
            SSAA_SAMPLE_LEVEL_MAX,
            Math.max(0, Math.round(opts.ssaaLevel)),
          )
        : SSAA_SAMPLE_LEVEL_CAPTURE;
    const prevInteractiveLevel = ssaaNode.sampleLevel;
    ssaaNode.sampleLevel = requestedLevel;
    setAA(AAMode.ssaa);

    // render desired size (synchronous)
    renderPipeline.render();

    return new Promise((resolve, reject) => {
      // grab image data
      renderer.domElement.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Failed to capture PNG"));

        // undo resize & reshape
        renderer.setDrawingBufferSize(
          origSize.width,
          origSize.height,
          origPixelRatio,
        );
        if (isOrthographic(camera)) {
          camera.left = origOrtho!.left;
          camera.right = origOrtho!.right;
          camera.top = origOrtho!.top;
          camera.bottom = origOrtho!.bottom;
          camera.zoom = origOrtho!.zoom;
        } else {
          camera.aspect =
            origSize.height > 0 ? origSize.width / origSize.height : 1;
        }
        camera.updateProjectionMatrix();

        ssaaNode.sampleLevel = prevInteractiveLevel;
        setAA(prevMode);

        // render original size to screen (synchronous, no flicker)
        renderPipeline.render();
      }, "image/png");
    });
  };

  return {
    renderer,
    renderPipeline,
    scene,
    get camera() {
      return camera;
    },
    setCamera,
    mesh,
    setAA,
    setSSAASampleLevel,
    lightMarkers,
    lights,
    ambient,
    setBackground(color: string, alpha: number) {
      bgColor.set(color);
      bgAlpha = Math.min(1, Math.max(0, alpha));
      renderer.setClearColor(bgColor, bgAlpha);
    },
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
    setReferenceMaterial(materialParams: MaterialParams) {
      refMaterial.colorNode = materialParams.baseColor.rgb;
      refMaterial.metalnessNode = materialParams.metalness;
      refMaterial.roughnessNode = materialParams.roughness;
      refMaterial.needsUpdate = true;
    },
    setLightVisible(index: number, visible: boolean) {
      const marker = lightMarkers[index];
      if (marker) marker.visible = visible;
    },
    resize,
    capturePng,
  };
}
