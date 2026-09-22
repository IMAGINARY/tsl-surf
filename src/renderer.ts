import {
  Scene,
  PerspectiveCamera,
  Mesh,
  MeshBasicMaterial,
  BoxGeometry,
  SphereGeometry,
  ConeGeometry,
  EdgesGeometry,
  WireframeGeometry,
  LineSegments,
  LineBasicMaterial,
  Color,
  Vector2,
  Vector3,
  DirectionalLight,
  PointLight,
  RectAreaLight,
  AmbientLight,
  DoubleSide,
} from "three";
import type { BufferGeometry, Material } from "three";
import {
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshPhongNodeMaterial,
  MeshToonNodeMaterial,
  MeshStandardNodeMaterial,
  MeshPhysicalNodeMaterial,
  RectAreaLightNode,
  WebGPURenderer,
  RenderPipeline,
  type Node,
} from "three/webgpu";
import { pass, renderOutput } from "three/tsl";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ssaaPass } from "three/addons/tsl/display/SSAAPassNode.js";
import { RectAreaLightTexturesLib } from "three/addons/lights/RectAreaLightTexturesLib.js";
import {
  SurfaceMaterialProperties,
  SurfacePhongMaterialProperties,
  SurfacePhysicalMaterialProperties,
  SurfaceStandardMaterialProperties,
} from "./rt/material";
import type { SurfaceModelKind } from "./rt/shading/model";
import {
  NO_PHYSICAL_FEATURES,
  type PhysicalFeatures,
} from "./rt/shading/physical";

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
 * {@link createReferenceMaterial}); the node inputs are the same ones the
 * matching backend drives (color, plus metalness/roughness or specular/
 * shininess). For Physical the enabled `features` select the same optional
 * feature node inputs so the comparison stays valid. The sphere is an ordinary
 * lit mesh, so no geometry overrides and no alpha binding (it is not the
 * premultiplied compositor).
 */
function applyReferenceMaterial(
  target: ReferenceNodeMaterial,
  material: SurfaceMaterialProperties,
  features: PhysicalFeatures,
): void {
  target.colorNode = material.baseColor.rgb;
  if (
    target instanceof MeshPhongNodeMaterial &&
    material instanceof SurfacePhongMaterialProperties
  ) {
    target.specularNode = material.specularColor.rgb;
    target.shininessNode = material.shininess;
  }
  if (
    target instanceof MeshStandardNodeMaterial &&
    material instanceof SurfaceStandardMaterialProperties
  ) {
    target.metalnessNode = material.metalness;
    target.roughnessNode = material.roughness;
  }
  if (
    target instanceof MeshPhysicalNodeMaterial &&
    material instanceof SurfacePhysicalMaterialProperties
  ) {
    target.iorNode = material.ior;
    target.specularColorNode = material.specularColor.rgb;
    target.specularIntensityNode = material.specularIntensity;
    if (features.clearcoat) {
      target.clearcoatNode = material.clearcoat;
      target.clearcoatRoughnessNode = material.clearcoatRoughness;
    }
    if (features.sheen) {
      target.sheenNode = material.sheen.rgb;
      target.sheenRoughnessNode = material.sheenRoughness;
    }
    if (features.iridescence) {
      target.iridescenceNode = material.iridescence;
      target.iridescenceIORNode = material.iridescenceIOR;
      target.iridescenceThicknessNode = material.iridescenceThickness;
    }
    if (features.retroreflection) {
      target.retroreflectivityNode = material.retroreflectivity;
    }
  }
}

// WebGPURenderer needs the LTC BRDF approximation tables registered before any
// RectAreaLightNode is built (the WebGLRenderer does this itself via
// RectAreaLightUniformsLib; the node path does not). Without it the rect-area
// light's setupDirectRectArea dereferences a null LTC lib.
RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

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
  camera: PerspectiveCamera;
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
   * Swap the reference sphere's stock material to match a lighting model
   * (value-level: the mesh material is replaced and recompiled once).
   */
  setReferenceModel(kind: SurfaceModelKind): void;
  /**
   * Bind the reference sphere to another surface's FRONT material uniforms
   * (color/metalness/roughness nodes swap; value-level — the mesh material
   * is recompiled once per swap by three's node cache, not per edit).
   */
  setReferenceMaterial(material: SurfaceMaterialProperties): void;
  /**
   * Update the compiled-in physical feature set and re-apply it to the
   * reference sphere's stock material (structural for the mesh only: it
   * recompiles the material once).
   */
  setReferenceFeatures(features: PhysicalFeatures): void;
  /** Show/hide the marker of light `index` in the default rig. */
  setLightVisible(index: number, visible: boolean): void;
  /** World-space marker spheres/slabs of the default light rig (gizmo handles). */
  readonly lightMarkers: Mesh[];
  /** The real mixed light rig feeding the stock lighting pipeline. */
  readonly lights: SceneLight[];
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
 * Default three-point rig, expressed in world space. `createScreenRenderer`
 * turns each entry into a real light of its `kind` (direction = position →
 * origin); the gizmo in main.ts moves them (value-level change, no rebuild).
 * The key is a soft rect-area light, the fill a point light with inverse-square
 * falloff, the rim a hard directional. Plain tuples, not `Vector3`/`Color`:
 * this is a serializable config literal, materialized into Three objects at
 * the renderer boundary.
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
  referenceMaterial: SurfaceMaterialProperties,
  referenceModel: SurfaceModelKind,
  features: PhysicalFeatures = NO_PHYSICAL_FEATURES,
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
  const camera = new PerspectiveCamera(FOV, 1, 0.01, 100);
  // Default view tuned for the Barth sextic default surface: close dolly
  // (distance ~1.6, was 2.2 matching the old pinhole model) with the camera
  // rolled so three cone mouths read at ~top/left/right, echoing the classic
  // SUFER Barth screenshot. Up must be perpendicular to the view direction
  // or TrackballControls re-rolls on the first drag.
  camera.position.set(0.9779, 0.4235, 1.1935);
  camera.up.set(-0.1678, 0.9643, -0.2047);
  camera.lookAt(0, 0, 0);

  const mesh = new Mesh(new BoxGeometry(2, 2, 2), initialMaterial);
  // The proxy box has no meaningful normals: the ray tracer overrides every
  // geometry global it reads, and a real `normal` attribute makes stock
  // materials add their screen-space "geometry roughness" (specular AA) term,
  // whose derivatives are undefined inside the non-uniform DFS loop.
  mesh.geometry.deleteAttribute("normal");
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

  // Markers for the world-space rig (see DEFAULT_LIGHTS above). Parented to
  // the scene; their position (and, for rect-area, orientation) mirrors the
  // light, so they double as handles for the TransformControls gizmo in
  // main.ts. Unlit basic material: these are indicators/handles, not lit
  // geometry.
  scene.add(camera);

  // The real mixed rig that feeds the stock lighting pipeline (lights() +
  // PhysicalLightingModel). One light per default-rig entry, of the entry's
  // `kind`; position = normalized `dir` × LIGHT_DISTANCE, aimed at the origin
  // (directional/rect-area). The marker at index i sits at the same point (and,
  // for rect-area, orientation) as lights[i], so the gizmo moves them together.
  // Position/color/intensity are value-level — mutating them never rebuilds the
  // shader; the light set and kinds are structural (build-time).
  const lights: SceneLight[] = DEFAULT_LIGHTS.map((light) => {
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
        scene.add(pl);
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
        scene.add(rl);
        return rl;
      }
      default: {
        const dl = new DirectionalLight(color, intensity);
        dl.position.copy(position);
        // Orient so the light's local -Z (its travel direction) points at the
        // origin, matching the initial `target`; the gizmo's rotate mode later
        // rewrites `target` from this quaternion (see main.ts).
        dl.lookAt(0, 0, 0);
        scene.add(dl);
        scene.add(dl.target);
        return dl;
      }
    }
  });

  // Ambient/hemispheric fill so unlit sides are not pure black. A real light
  // so the stock lighting model picks it up (value-level like the rest).
  const ambient = new AmbientLight(new Color(...AMBIENT));
  scene.add(ambient);

  const markerGeo = new SphereGeometry(0.07, 16, 12);
  const lightMarkers = DEFAULT_LIGHTS.map((light, index) => {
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
    marker.position.copy(lights[index].position);
    if (light.kind !== "point")
      marker.quaternion.copy(lights[index].quaternion);
    marker.visible = false;
    marker.userData.lightIndex = index;
    marker.userData.lightKind = light.kind;
    scene.add(marker);
    return marker;
  });

  // Reference mesh sphere for shading comparison: radius 1 = the unit-sphere
  // clip, so the ray-traced Ball preset (x^2+y^2+z^2-1 at matching zoom)
  // coincides with it. Lit by the SAME scene rig through the stock pipeline;
  // its stock material matches the selected lighting model and its node inputs
  // are the raytracer's front material properties, so material edits drive both
  // in lockstep. Placed beside the proxy box (main.ts shifts the box left) for
  // side-by-side comparison.
  let refMaterial: ReferenceNodeMaterial =
    createReferenceMaterial(referenceModel);
  let refMaterialProps: SurfaceMaterialProperties = referenceMaterial;
  applyReferenceMaterial(refMaterial, referenceMaterial, features);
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
  const scenePass = pass(scene, camera);
  const ssaaNode = ssaaPass(scene, camera);
  ssaaNode.sampleLevel = SSAA_SAMPLE_LEVEL_DEFAULT;
  // HalfFloatType accumulation target (PassNode) makes the "unbiased" rounding
  // trick a no-op in practice, and its unequal per-sample weights visibly
  // fatten sub-pixel highlights. Equal weights keep them tight.
  ssaaNode.unbiased = false;
  const aaChains: Record<AAMode, Node> = {
    [AAMode.off]: renderOutput(scenePass),
    [AAMode.fxaa]: fxaa(renderOutput(scenePass)),
    [AAMode.ssaa]: renderOutput(ssaaNode),
  };
  let aaMode: AAMode = AAMode.off;
  const setAA = (mode: AAMode) => {
    if (mode === aaMode) return;
    aaMode = mode;
    renderPipeline.outputNode = aaChains[mode];
    renderPipeline.needsUpdate = true;
  };
  setAA(AAMode.fxaa);
  // Interactive SSAA quality, adjustable from the UI (value-level).
  let ssaaLevel = SSAA_SAMPLE_LEVEL_DEFAULT;
  const setSSAASampleLevel = (level: number) => {
    ssaaLevel = Math.min(SSAA_SAMPLE_LEVEL_MAX, Math.max(0, Math.round(level)));
    ssaaNode.sampleLevel = ssaaLevel;
  };

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = h > 0 ? w / h : 1;
    camera.updateProjectionMatrix();
  };
  resize();

  const capturePng = async (
    width: number,
    height: number,
    opts?: { ssaaLevel?: number },
  ): Promise<Blob> => {
    // resize & reshape
    const origSize = new Vector2();
    renderer.getSize(origSize);
    const origPixelRatio = renderer.getPixelRatio();
    renderer.setDrawingBufferSize(width, height, 1);
    camera.aspect = height > 0 ? width / height : 1;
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
        camera.aspect =
          origSize.height > 0 ? origSize.width / origSize.height : 1;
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
    camera,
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
    setReferenceModel(kind: SurfaceModelKind) {
      const next = createReferenceMaterial(kind);
      reference.material = next;
      refMaterial.dispose();
      refMaterial = next;
    },
    setReferenceMaterial(material: SurfaceMaterialProperties) {
      refMaterialProps = material;
      applyReferenceMaterial(refMaterial, material, features);
      refMaterial.needsUpdate = true;
    },
    setReferenceFeatures(next: PhysicalFeatures) {
      features = next;
      applyReferenceMaterial(refMaterial, refMaterialProps, features);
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
