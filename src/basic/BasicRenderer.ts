import { Color, Quaternion, Vector2, Vector3 } from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { float, uniform } from "three/tsl";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import {
  AAMode as ScreenAAMode,
  createScreenRenderer,
  type ScreenRenderer,
} from "../renderer";
import { MaterialParams } from "../rt/material";
import { NodeType } from "../algorithm/interpolation";
import type { TSLNode } from "../expression/compile-tsl";
import { ParseError } from "../expression/errors";
import {
  analyzeSurface,
  buildSurfaceMaterial,
  type AnalyzedSurface,
} from "./build";
import {
  AAMode,
  ImageFormat,
  type CaptureOptions,
  type Quaternion4,
  type RGBA,
  type SetEquationResult,
} from "./types";
import {
  DEFAULT_AMBIENT,
  DEFAULT_BACK_COLOR,
  DEFAULT_EQUATION,
  DEFAULT_FRONT_COLOR,
  DEFAULT_LIGHTS,
  DEFAULT_PARAMETERS,
  DEFAULT_ROTATION_MATRIX,
  DEFAULT_ZOOM,
} from "./defaults";

/** Interactive SSAA sample level (2^level samples). */
const SSAA_LEVEL_DEFAULT = 2;
/** SSAA sample level used when a capture requests SSAA without a level. */
const SSAA_LEVEL_CAPTURE = 4;
/** three's SSAAPassNode jitter table caps the useful level at 5. */
const SSAA_LEVEL_MAX = 5;

/** Fallback interpolation degree for non-polynomial expressions. */
const APPROX_DEGREE = 8;
/** Bisection runtime-loop bound. */
const MAX_ITERATIONS = 16;
/** Bisection early-stop tolerance. */
const TOLERANCE = 1e-4;

/** Initial camera distance before the first `setSize` fit. */
const INITIAL_DISTANCE = 2;

/** Construction options for {@link BasicRenderer}. */
export interface BasicRendererOptions {
  equation?: string;
  parameters?: Record<string, number>;
  frontColor?: RGBA;
  backColor?: RGBA;
  zoom?: number;
  rotation?: Quaternion4;
  /** CSS color for the background; defaults to white. */
  background?: string;
}

/** Initial parameter value convention (matches the app's parameter panel). */
function defaultParameterValue(name: string): number {
  return name === "a" ? 1 : 0.5;
}

/**
 * A self-contained implicit-surface renderer with a minimal, three-free
 * public API. It wraps the app's proven screen renderer (`createScreenRenderer`
 * from `../renderer`) — same ray-tracing parts, stock lighting and AA render
 * pipeline — and adds the single-surface ergonomics: a mutable equation,
 * parameter uniforms, front/back colors, surface zoom/rotation, an
 * on-demand render loop, and image capture.
 *
 * Interaction (rotate / zoom, mouse and touch, with inertia) is delegated to
 * three's pointer-event-based `TrackballControls`; the camera is a
 * `PerspectiveCamera` fitted so the unit-sphere clip fills the viewport.
 */
export class BasicRenderer {
  readonly #screen: ScreenRenderer;
  readonly #controls: TrackballControls;
  readonly #materialParams: MaterialParams;
  readonly #zoomU: UniformNode<"float", number>;
  readonly #toleranceU: UniformNode<"float", number>;

  #paramUniforms = new Map<string, UniformNode<"float", number>>();
  #paramValues = new Map<string, number>();
  #analyzed: AnalyzedSurface;
  #equation: string;
  #aaMode: AAMode = AAMode.fxaa;
  #ssaaLevel = SSAA_LEVEL_DEFAULT;
  #currentMaterial?: MeshBasicNodeMaterial;
  #needsRender = true;
  #disposed = false;
  /** Camera distance that makes the unit-sphere clip touch the viewport. */
  #fitDistance = INITIAL_DISTANCE;

  private constructor(
    options: BasicRendererOptions,
    screen: ScreenRenderer,
    materialParams: MaterialParams,
  ) {
    this.#screen = screen;
    this.#materialParams = materialParams;
    this.#equation = options.equation ?? DEFAULT_EQUATION;
    this.#analyzed = analyzeSurface(this.#equation, APPROX_DEGREE);

    for (const [name, value] of Object.entries(
      options.parameters ?? DEFAULT_PARAMETERS,
    ))
      this.#paramValues.set(name, value);

    this.#zoomU = uniform(options.zoom ?? DEFAULT_ZOOM);
    this.#toleranceU = uniform(TOLERANCE);

    this.#controls = new TrackballControls(
      screen.camera,
      screen.renderer.domElement,
    );
    this.#controls.target.set(0, 0, 0);
    // Rotation only: TrackballControls' dolly is folded into the surface-zoom
    // uniform (see #tick) so the clip sphere keeps filling the viewport;
    // panning would move the clip sphere off-center. Damping (inertia) is on
    // by default.
    this.#controls.noPan = true;
    this.#controls.addEventListener("change", this.#requestRender);

    this.#applyAA(AAMode.fxaa);
    this.setRotation(
      options.rotation
        ? options.rotation
        : quaternionFromMatrix(DEFAULT_ROTATION_MATRIX),
    );
  }

  /**
   * Create a renderer inside `container`. The container should have a
   * non-zero layout size; see {@link setSize}.
   */
  static async create(
    container: HTMLElement,
    options: BasicRendererOptions = {},
  ): Promise<BasicRenderer> {
    const materialParams = new MaterialParams();
    const front = options.frontColor ?? DEFAULT_FRONT_COLOR;
    materialParams.baseColor.value.setRGB(front[0], front[1], front[2]);
    materialParams.setAlpha(front[3]);
    const back = options.backColor ?? DEFAULT_BACK_COLOR;
    materialParams.backBaseColor.value.setRGB(back[0], back[1], back[2]);
    materialParams.setBackAlpha(back[3]);

    const placeholder = new MeshBasicNodeMaterial();
    placeholder.colorNode = float(0);
    const screen = await createScreenRenderer(
      container,
      placeholder,
      materialParams,
    );

    // The app styles its canvas via CSS; the bare canvas would otherwise take
    // its drawing-buffer size (× devicePixelRatio) as its CSS size and
    // overflow the container.
    const canvas = screen.renderer.domElement;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";

    // Adapt the app's default rig to the initial scene (jsurf): same light
    // objects, value-level color/position edits — no shader rebuild.
    applyInitialLights(screen);
    // The RenderPipeline's scene pass is what fills the canvas; a scene
    // background (plus the renderer clear color) makes it opaque.
    const background = options.background ?? "#ffffff";
    screen.scene.background = new Color(background);
    screen.setBackground(background, 1);

    const instance = new BasicRenderer(options, screen, materialParams);
    instance.#rebuild(instance.#analyzed);
    instance.setSize(container.clientWidth, container.clientHeight);
    screen.renderer.setAnimationLoop(instance.#tick);
    instance.#requestRender();
    return instance;
  }

  // --- surface equation -----------------------------------------------------

  /**
   * Set the surface expression `f(x, y, z) = 0`. On success the shader is
   * rebuilt and the free parameter names are returned; on failure the current
   * surface is kept and the parse error (with position) is returned.
   */
  setSurfaceEquation(source: string): SetEquationResult {
    try {
      const analyzed = analyzeSurface(source.trim(), APPROX_DEGREE);
      this.#rebuild(analyzed);
      this.#equation = source;
      this.#requestRender();
      return { ok: true, parameters: analyzed.params };
    } catch (e) {
      if (e instanceof ParseError)
        return {
          ok: false,
          code: e.code,
          message: e.message,
          pos: e.pos,
          input: e.input,
        };
      throw e;
    }
  }

  /** The current surface expression source. */
  getSurfaceEquation(): string {
    return this.#equation;
  }

  // --- parameters -----------------------------------------------------------

  /** All free parameters of the current expression, as a record. */
  getParameters(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, u] of this.#paramUniforms) out[name] = u.value;
    return out;
  }

  /**
   * Apply parameter values. Unknown names are ignored; missing names keep
   * their current value.
   */
  setParameters(values: Record<string, number>): void {
    for (const [name, value] of Object.entries(values)) {
      if (!Number.isFinite(value)) continue;
      const u = this.#paramUniforms.get(name);
      if (!u) continue; // filter parameters the expression does not define
      u.value = value;
      this.#paramValues.set(name, value);
    }
    this.#requestRender();
  }

  // --- materials ------------------------------------------------------------

  /** Front-side color as `[r, g, b, a]` (components in [0, 1]). */
  getFrontColor(): RGBA {
    const c = this.#materialParams.baseColor.value;
    return [c.r, c.g, c.b, this.#materialParams.alpha.value];
  }

  setFrontColor(color: RGBA): void {
    this.#materialParams.baseColor.value.setRGB(color[0], color[1], color[2]);
    this.#materialParams.setAlpha(color[3]);
    this.#requestRender();
  }

  /** Back-side color as `[r, g, b, a]` (components in [0, 1]). */
  getBackColor(): RGBA {
    const c = this.#materialParams.backBaseColor.value;
    return [c.r, c.g, c.b, this.#materialParams.backAlpha.value];
  }

  setBackColor(color: RGBA): void {
    this.#materialParams.backBaseColor.value.setRGB(
      color[0],
      color[1],
      color[2],
    );
    this.#materialParams.setBackAlpha(color[3]);
    this.#requestRender();
  }

  // --- view -----------------------------------------------------------------

  /** Surface zoom (evaluates `f(point / zoom)`). */
  getZoom(): number {
    return this.#zoomU.value;
  }

  setZoom(zoom: number): void {
    this.#zoomU.value = Math.max(1e-4, zoom);
    this.#requestRender();
  }

  /** Surface rotation as a quaternion `[x, y, z, w]`. */
  getRotation(): Quaternion4 {
    const q = this.#screen.camera.quaternion.clone().invert();
    return [q.x, q.y, q.z, q.w];
  }

  /**
   * Set the surface rotation. The quaternion is normalized; the camera is
   * oriented to its inverse (rotating the camera is equivalent to rotating
   * the surface the other way).
   */
  setRotation(rotation: Quaternion4): void {
    const q = new Quaternion(
      rotation[0],
      rotation[1],
      rotation[2],
      rotation[3],
    ).normalize();
    const camQ = q.invert();
    const camera = this.#screen.camera;
    const distance = camera.position.length() || this.#fitDistance;
    camera.position
      .copy(new Vector3(0, 0, distance).applyQuaternion(camQ))
      .setLength(distance);
    camera.up.copy(new Vector3(0, 1, 0).applyQuaternion(camQ));
    camera.lookAt(0, 0, 0);
    this.#controls.update();
    this.#requestRender();
  }

  // --- sizing / capture -----------------------------------------------------

  /**
   * Resize to `width` × `height` CSS pixels and re-fit the camera so the
   * unit-sphere clip fills the viewport, touching the boundary on the two
   * tight sides (top/bottom for landscape, left/right for portrait).
   */
  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const camera = this.#screen.camera;
    this.#screen.renderer.setSize(w, h, false);
    camera.aspect = w / h;
    this.#fitClipSphere(w / h);
    // TrackballControls caches the element's screen metrics (used by its
    // mouse-rotation math) at construction/handleResize; refresh them whenever
    // the size changes, otherwise it was built against a zero-size container.
    this.#controls.handleResize();
    this.#requestRender();
  }

  /**
   * Render a square image and return it as a blob; the caller owns the blob
   * and should release it (e.g. `URL.revokeObjectURL`).
   */
  async captureImage(
    size: number,
    options: CaptureOptions = {},
  ): Promise<Blob> {
    const dimension = Math.max(1, Math.round(size));
    const { renderer, camera, renderPipeline } = this.#screen;

    const originalSize = new Vector2();
    renderer.getSize(originalSize);
    const originalPixelRatio = renderer.getPixelRatio();
    const previousAA = this.#aaMode;
    const previousLevel = this.#ssaaLevel;
    const previousAspect = camera.aspect;
    const previousDistance = camera.position.length();
    const previousFitDistance = this.#fitDistance;

    renderer.setDrawingBufferSize(dimension, dimension, 1);
    camera.aspect = 1;
    this.#fitClipSphere(1);

    const aa = options.antiAliasing;
    if (aa?.type === AAMode.ssaa)
      this.#ssaaLevel = Math.min(
        SSAA_LEVEL_MAX,
        Math.max(0, Math.round(aa.level ?? SSAA_LEVEL_CAPTURE)),
      );
    this.#applyAA(aa?.type ?? AAMode.fxaa);

    renderPipeline.render();

    const format = options.format?.type ?? ImageFormat.png;
    const quality = options.format?.quality;
    const blob = await new Promise<Blob>((resolve, reject) => {
      renderer.domElement.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("captureImage failed"))),
        format,
        quality,
      );
    });

    renderer.setDrawingBufferSize(
      originalSize.width,
      originalSize.height,
      originalPixelRatio,
    );
    camera.aspect = previousAspect;
    camera.position.setLength(previousDistance);
    this.#fitDistance = previousFitDistance;
    camera.updateProjectionMatrix();
    this.#ssaaLevel = previousLevel;
    this.#applyAA(previousAA);

    renderPipeline.render();
    return blob;
  }

  /** Stop the render loop and release GPU resources. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#screen.renderer.setAnimationLoop(null);
    this.#controls.dispose();
    this.#currentMaterial?.dispose();
    this.#screen.renderer.domElement.remove();
    this.#screen.renderer.dispose();
  }

  // --- internals ------------------------------------------------------------

  #tick = (): void => {
    this.#controls.update();
    // Fold TrackballControls' perspective dolly into the surface-zoom uniform
    // and restore the fitted distance, so the clip sphere keeps filling the
    // viewport. Dolly farther (zoom out) => smaller surface zoom.
    const camera = this.#screen.camera;
    const distance = camera.position.length();
    if (Math.abs(distance - this.#fitDistance) > 1e-4) {
      this.#zoomU.value = Math.min(
        50,
        Math.max(0.02, this.#zoomU.value * (this.#fitDistance / distance)),
      );
      camera.position.setLength(this.#fitDistance);
      this.#needsRender = true;
    }
    if (!this.#needsRender || this.#disposed) return;
    this.#screen.renderPipeline.render();
    this.#needsRender = false;
  };

  #requestRender = (): void => {
    this.#needsRender = true;
  };

  #fitClipSphere(aspect: number): void {
    // Place the camera so the unit sphere is tangent to the tighter frustum
    // axis (vertical for landscape, horizontal for portrait). For a sphere of
    // radius 1, tangency needs distance 1 / sin(halfFov).
    const camera = this.#screen.camera;
    const halfFovY = (camera.fov * Math.PI) / 360;
    const tanY = Math.tan(halfFovY);
    const tanX = tanY * aspect;
    const sinY = tanY / Math.hypot(1, tanY);
    const sinX = tanX / Math.hypot(1, tanX);
    this.#fitDistance = Math.max(1 / sinY, 1 / sinX);
    if (camera.position.lengthSq() === 0)
      camera.position.set(0, 0, this.#fitDistance);
    camera.position.setLength(this.#fitDistance);
    camera.updateProjectionMatrix();
  }

  #applyAA(mode: AAMode): void {
    this.#aaMode = mode;
    this.#screen.setAA(mode as unknown as ScreenAAMode);
    if (mode === AAMode.ssaa) this.#screen.setSSAASampleLevel(this.#ssaaLevel);
  }

  #rebuild(analyzed: AnalyzedSurface): void {
    this.#analyzed = analyzed;
    const material = this.#buildMaterial(analyzed);
    this.#screen.setMaterial(material);
    this.#currentMaterial?.dispose();
    this.#currentMaterial = material;
  }

  #buildMaterial(analyzed: AnalyzedSurface): MeshBasicNodeMaterial {
    // Only parameters the expression actually defines are bound; any stale
    // uniform from a previous expression is dropped here.
    const paramNodes: Record<string, TSLNode> = {};
    const next = new Map<string, UniformNode<"float", number>>();
    for (const name of analyzed.params) {
      const u =
        this.#paramUniforms.get(name) ??
        uniform(this.#paramValues.get(name) ?? defaultParameterValue(name));
      next.set(name, u);
      paramNodes[name] = u;
    }
    this.#paramUniforms = next;

    return buildSurfaceMaterial({
      surfaces: [
        {
          ast: analyzed.ast,
          gradAst: analyzed.gradAst,
          defs: analyzed.defs,
          material: this.#materialParams,
          enabled: uniform(true),
          degree: analyzed.degree,
          nodeType: NodeType.equidistant,
        },
      ],
      params: paramNodes,
      zoom: this.#zoomU,
      sceneLights: this.#screen.lights,
      ambient: this.#screen.ambient,
      tolerance: this.#toleranceU,
      maxIterations: MAX_ITERATIONS,
    });
  }
}

/** Build a quaternion from a row-major 4×4 rotation matrix. */
function quaternionFromMatrix(m: readonly number[]): Quaternion4 {
  const q = new Quaternion();
  const te = m;
  const m00 = te[0],
    m01 = te[1],
    m02 = te[2],
    m10 = te[4],
    m11 = te[5],
    m12 = te[6],
    m20 = te[8],
    m21 = te[9],
    m22 = te[10];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    q.set((m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s);
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    q.set(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    q.set((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    q.set((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }
  return [q.x, q.y, q.z, q.w];
}

/** Recolor/reposition the app's default light rig to the jsurf initial scene. */
function applyInitialLights(screen: ScreenRenderer): void {
  screen.lights.forEach((dl, i) => {
    const light = DEFAULT_LIGHTS[i];
    if (!light) return;
    const [r, g, b] = light.dir;
    const len = Math.hypot(r, g, b) || 1;
    dl.position.set((r / len) * 1.6, (g / len) * 1.6, (b / len) * 1.6);
    dl.color.setRGB(light.color[0], light.color[1], light.color[2]);
  });
  screen.ambient.color.setRGB(...DEFAULT_AMBIENT);
}
