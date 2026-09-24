import {
  Color,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
} from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { float, uniform } from "three/tsl";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import {
  AAMode as ScreenAAMode,
  CameraType,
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
  /** Initial camera fov in degrees; 0 selects the orthographic camera. */
  fov?: number;
  /** Background color+alpha (linear RGB, alpha in [0,1]); defaults to white. */
  background?: RGBA;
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
 * three's pointer-event-based `TrackballControls`; the camera is an
 * `OrthographicCamera` whose frustum is fitted so the unit-sphere clip fills
 * the viewport.
 */
export class BasicRenderer {
  readonly #screen: ScreenRenderer;
  #controls: TrackballControls;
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
  #camera: PerspectiveCamera | OrthographicCamera;
  #cameraType: CameraType;
  #fov: number;
  #viewportWidth = 1;
  #viewportHeight = 1;
  /** Camera distance that makes the clip sphere touch the tight viewport axis. */
  #fitDistance = INITIAL_DISTANCE;
  /** Background color+alpha; alpha < 1 blends with the page behind the canvas. */
  #background: RGBA = [1, 1, 1, 1];

  private constructor(
    options: BasicRendererOptions,
    screen: ScreenRenderer,
    materialParams: MaterialParams,
  ) {
    this.#screen = screen;
    this.#camera = screen.camera;
    this.#fov = Math.max(0, options.fov ?? 0);
    this.#background = options.background ?? [1, 1, 1, 1];
    this.#cameraType =
      this.#fov > 0 ? CameraType.perspective : CameraType.orthographic;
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
      this.#camera,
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
      {
        cameraType:
          (options.fov ?? 0) > 0
            ? CameraType.perspective
            : CameraType.orthographic,
      },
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
    const instance = new BasicRenderer(options, screen, materialParams);
    instance.#applyBackground();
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

  // --- background -----------------------------------------------------------

  /** Background as `[r, g, b, a]` (linear RGB, alpha in [0, 1]). */
  getBackground(): RGBA {
    return [
      this.#background[0],
      this.#background[1],
      this.#background[2],
      this.#background[3],
    ];
  }

  setBackground(color: RGBA): void {
    this.#background = [color[0], color[1], color[2], color[3]];
    this.#applyBackground();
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
    const q = this.#camera.quaternion.clone().invert();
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
    const camera = this.#camera;
    const distance = camera.position.length() || INITIAL_DISTANCE;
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
    this.#viewportWidth = Math.max(1, Math.round(width));
    this.#viewportHeight = Math.max(1, Math.round(height));
    this.#screen.renderer.setSize(
      this.#viewportWidth,
      this.#viewportHeight,
      false,
    );
    this.#applyProjection();
    this.#applyFit();
    // TrackballControls caches the element's screen metrics (used by its
    // mouse-rotation math) at construction/handleResize; refresh them whenever
    // the size changes, otherwise it was built against a zero-size container.
    this.#controls.handleResize();
    this.#requestRender();
  }

  /** Camera vertical field of view in degrees; 0 means orthographic. */
  getCameraFov(): number {
    return this.#fov;
  }

  /**
   * Set the camera field of view. A value of 0 switches to an orthographic
   * camera; a positive value switches to (or updates) a perspective camera.
   * The clip sphere stays as large as possible: the camera is refitted.
   */
  setCameraFov(fov: number): void {
    const next = Math.max(0, fov);
    const nextType =
      next > 0 ? CameraType.perspective : CameraType.orthographic;
    this.#fov = next;
    if (nextType !== this.#cameraType) {
      this.#cameraType = nextType;
      this.#swapCamera();
      // The ray construction depends on the projection type (structural).
      this.#rebuild(this.#analyzed);
    }
    this.#applyProjection();
    this.#applyFit();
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
    const renderer = this.#screen.renderer;
    const previousWidth = this.#viewportWidth;
    const previousHeight = this.#viewportHeight;
    const previousPixelRatio = renderer.getPixelRatio();
    const previousAA = this.#aaMode;
    const previousLevel = this.#ssaaLevel;

    const aa = options.antiAliasing;
    if (aa?.type === AAMode.ssaa)
      this.#ssaaLevel = Math.min(
        SSAA_LEVEL_MAX,
        Math.max(0, Math.round(aa.level ?? SSAA_LEVEL_CAPTURE)),
      );
    this.#applyAA(aa?.type ?? AAMode.fxaa);

    // Resize to the square capture view and let the normal on-demand loop
    // render it (the direct-render path does not settle the pipeline), then
    // grab the canvas.
    renderer.setPixelRatio(1);
    this.setSize(dimension, dimension);
    await this.#nextFrames(2);

    const format = options.format?.type ?? ImageFormat.png;
    const quality = options.format?.quality;
    const raw = await new Promise<Blob>((resolve, reject) => {
      renderer.domElement.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("captureImage failed"))),
        ImageFormat.png,
      );
    });

    this.#ssaaLevel = previousLevel;
    this.#applyAA(previousAA);
    renderer.setPixelRatio(previousPixelRatio);
    this.setSize(previousWidth, previousHeight);
    await this.#nextFrames(1);

    return this.#compositeBackground(raw, dimension, format, quality);
  }

  /** Await `count` rendered frames (two rAFs each, so the loop renders). */
  #nextFrames(count: number): Promise<void> {
    return new Promise((resolve) => {
      const wait = (remaining: number) => {
        if (remaining <= 0) {
          resolve();
          return;
        }
        requestAnimationFrame(() =>
          requestAnimationFrame(() => wait(remaining - 1)),
        );
      };
      wait(count);
    });
  }

  /** Draw `raw` over the background color and re-encode as `format`. */
  async #compositeBackground(
    raw: Blob,
    size: number,
    format: ImageFormat,
    quality?: number,
  ): Promise<Blob> {
    const bitmap = await createImageBitmap(raw);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const [r, g, b] = this.#background;
    ctx.fillStyle = new Color().setRGB(r, g, b).getStyle();
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("captureImage failed"))),
        format,
        quality,
      );
    });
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
    // Fold TrackballControls' dolly/zoom into the surface-zoom uniform and
    // restore the fitted camera, so the clip sphere keeps filling the viewport.
    const camera = this.#camera;
    if (camera instanceof OrthographicCamera) {
      const zoom = camera.zoom;
      if (Math.abs(zoom - 1) > 1e-6) {
        this.#zoomU.value = Math.min(
          50,
          Math.max(0.02, this.#zoomU.value / zoom),
        );
        camera.zoom = 1;
        camera.updateProjectionMatrix();
        this.#needsRender = true;
      }
    } else {
      const distance = camera.position.length();
      if (Math.abs(distance - this.#fitDistance) > 1e-4) {
        this.#zoomU.value = Math.min(
          50,
          Math.max(0.02, this.#zoomU.value * (this.#fitDistance / distance)),
        );
        camera.position.setLength(this.#fitDistance);
        this.#needsRender = true;
      }
    }
    if (!this.#needsRender || this.#disposed) return;
    this.#screen.renderPipeline.render();
    this.#needsRender = false;
  };

  #requestRender = (): void => {
    this.#needsRender = true;
  };

  #viewportAspect(): number {
    return this.#viewportHeight > 0
      ? this.#viewportWidth / this.#viewportHeight
      : 1;
  }

  /** Write the current projection into the camera (no fit). */
  #applyProjection(aspect: number = this.#viewportAspect()): void {
    const camera = this.#camera;
    if (camera instanceof PerspectiveCamera) {
      camera.fov = this.#fov;
      camera.aspect = aspect;
    } else {
      // Orthographic: frustum sized so the unit clip touches the tight axis.
      const halfHeight = aspect >= 1 ? 1 : 1 / aspect;
      const halfWidth = halfHeight * aspect;
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.zoom = 1;
    }
    camera.updateProjectionMatrix();
  }

  /** Move the camera so the unit-sphere clip is as large as possible. */
  #applyFit(aspect: number = this.#viewportAspect()): void {
    const camera = this.#camera;
    if (camera instanceof PerspectiveCamera) {
      // Sphere-tangent-to-view-cone distance, tight axis.
      const halfFovY = (this.#fov * Math.PI) / 360;
      const tanY = Math.tan(halfFovY);
      const tanX = tanY * aspect;
      const sinY = tanY / Math.hypot(1, tanY);
      const sinX = tanX / Math.hypot(1, tanX);
      this.#fitDistance = 1 / Math.min(sinY, sinX);
      if (camera.position.lengthSq() === 0)
        camera.position.set(0, 0, this.#fitDistance);
      camera.position.setLength(this.#fitDistance);
    } else {
      // Orthographic framing is set by the frustum; keep a fixed plane.
      this.#fitDistance = INITIAL_DISTANCE;
      camera.position.setLength(INITIAL_DISTANCE);
    }
    // Near/far bracket the clip sphere (and the box corners, reach √3), so a
    // large fov-induced camera distance never falls past the far plane.
    const distance = camera.position.length();
    const reach = Math.sqrt(3) + 0.1;
    camera.near = Math.max(0.01, distance - reach);
    camera.far = distance + reach;
    camera.updateProjectionMatrix();
  }

  /** Swap the camera object (projection type change) and rebind controls. */
  #swapCamera(): void {
    const rotation = this.getRotation();
    const aspect = this.#viewportAspect();
    this.#controls.dispose();
    const camera =
      this.#cameraType === CameraType.orthographic
        ? new OrthographicCamera(-aspect, aspect, 1, -1, 0.01, 100)
        : new PerspectiveCamera(this.#fov, aspect, 0.01, 100);
    this.#camera = camera;
    this.#screen.setCamera(camera);
    this.#controls = new TrackballControls(
      camera,
      this.#screen.renderer.domElement,
    );
    this.#controls.target.set(0, 0, 0);
    this.#controls.noPan = true;
    this.#controls.addEventListener("change", this.#requestRender);
    this.setRotation(rotation);
    this.#controls.handleResize();
  }

  #applyAA(mode: AAMode): void {
    this.#aaMode = mode;
    this.#screen.setAA(mode as unknown as ScreenAAMode);
    if (mode === AAMode.ssaa) this.#screen.setSSAASampleLevel(this.#ssaaLevel);
  }

  /**
   * Apply the background. Opaque uses `scene.background` (the pass fill);
   * translucent clears to the color with alpha so the page blends through.
   */
  /**
   * Apply the background. The render pipeline fills the frame from
   * `scene.background` (the clear color is ignored, and a `backgroundNode`
   * loses alpha), so opacity is resolved here by blending the background
   * color over the page base (white) and writing an opaque scene background.
   */
  #applyBackground(): void {
    const renderer = this.#screen.renderer;
    const [r, g, b, a] = this.#background;
    const alpha = Math.min(1, Math.max(0, a));
    const color = new Color(1, 1, 1).lerp(new Color().setRGB(r, g, b), alpha);
    this.#screen.scene.background = color;
    (
      this.#screen.scene as unknown as { backgroundNode: unknown }
    ).backgroundNode = null;
    renderer.setClearColor(color, 1);
    renderer.domElement.style.backgroundColor = "";
    this.#requestRender();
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
      cameraType: this.#cameraType,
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
