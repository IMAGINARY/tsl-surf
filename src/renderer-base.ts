import {
  AmbientLight,
  Color,
  DirectionalLight,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  Vector2,
} from "three";
import { RenderPipeline, WebGPURenderer, type Node } from "three/webgpu";
import { pass, renderOutput } from "three/tsl";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ssaaPass } from "three/addons/tsl/display/SSAAPassNode.js";
import { CameraType } from "./rt/types";
import {
  AAMode,
  ImageFormat,
  SSAA_SAMPLE_LEVEL_CAPTURE,
  SSAA_SAMPLE_LEVEL_DEFAULT,
  SSAA_SAMPLE_LEVEL_MAX,
  type CaptureOptions,
} from "./types";

/** fov matching the old pinhole model: ray dir (px,py,1), px,py ∈ [-1,1]. */
export const DEFAULT_FOV = 90;

/** A directional light spec: `dir` points toward the light; color is linear. */
export interface LightSpec {
  dir: [number, number, number];
  color: [number, number, number];
}

/**
 * Build a real directional rig + ambient fill for the stock lighting model.
 * The marker at index i sits at lights[i].position; positions/colors are
 * value-level (mutating them never rebuilds the shader).
 */
export function createLightRig(
  lights: readonly LightSpec[],
  ambient: readonly [number, number, number],
): { lights: DirectionalLight[]; ambient: AmbientLight } {
  const rig = lights.map((light) => {
    const dl = new DirectionalLight(new Color(...light.color));
    const l = Math.hypot(...light.dir) || 1;
    dl.position.set(
      (light.dir[0] / l) * 1.6,
      (light.dir[1] / l) * 1.6,
      (light.dir[2] / l) * 1.6,
    );
    return dl;
  });
  return { lights: rig, ambient: new AmbientLight(new Color(...ambient)) };
}

/** Dependencies produced by `createAsyncDeps` and consumed by the constructor. */
export interface RendererBaseDeps {
  container: HTMLElement;
  /** Already `init()`-ed WebGPU renderer. */
  renderer: WebGPURenderer;
  cameraType?: CameraType;
  fov?: number;
}

/**
 * Shared renderer core: WebGPU renderer, scene, camera, and the AA
 * `RenderPipeline`. Construction is deferred — subclasses implement
 * `createAsyncDeps` (which creates and awaits the async deps) and a
 * constructor that takes exactly those deps; callers use the inherited
 * `create()`. Concrete scene content (mesh, lights, overlays) belongs to
 * subclasses.
 */
export abstract class RendererBase {
  readonly renderer: WebGPURenderer;
  /** The render pipeline driving all on-screen output — loop/capture must call `renderPipeline.render()`, never `renderer.render()`. */
  readonly renderPipeline: RenderPipeline;
  readonly scene: Scene;
  protected _camera: PerspectiveCamera | OrthographicCamera;

  #ssaaNode!: ReturnType<typeof ssaaPass>;
  #aaChains!: Record<AAMode, Node>;
  #aaMode: AAMode = AAMode.fxaa;
  #ssaaLevel = SSAA_SAMPLE_LEVEL_DEFAULT;
  #disposed = false;

  /**
   * Create and await every object required to construct the renderer
   * synchronously. Subclasses narrow the argument list.
   */
  protected static async createAsyncDeps(
    ...args: any[]
  ): Promise<RendererBaseDeps> {
    const [container] = args as [HTMLElement];
    // antialias:false — MSAA only smooths triangle edges, never the ray-traced
    // surface, and its 4× sample count conflicts with SSAAPassNode's internal
    // depth copy (WebGPU forbids 1×→4× texture copies). AA is handled by the
    // RenderPipeline. alpha:true so the page background shows through.
    const renderer = new WebGPURenderer({ antialias: false, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(new Color(0xffffff), 0);
    container.appendChild(renderer.domElement);
    renderer.domElement.style.background = "transparent";
    await renderer.init();
    return { container, renderer };
  }

  protected constructor(deps: RendererBaseDeps) {
    this.renderer = deps.renderer;
    this.scene = new Scene();
    this._camera = this.createCamera(
      deps.cameraType ?? CameraType.perspective,
      1,
      deps.fov ?? DEFAULT_FOV,
    );
    // One RenderPipeline, three prebuilt output chains hot-swapped via
    // outputNode (value-level; each chain compiles its quad program once, then
    // caches). All chains end in `renderOutput` (tone mapping + sRGB), so the
    // color transform stays off.
    this.renderPipeline = new RenderPipeline(this.renderer);
    this.renderPipeline.outputColorTransform = false;
    this.#rebuildChains();
  }

  /** Await `createAsyncDeps` and construct `this` (the concrete subclass). */
  static async create<T extends RendererBase>(
    this: { prototype: T },
    ...args: any[]
  ): Promise<T> {
    const ctor = this as unknown as {
      createAsyncDeps(...a: any[]): Promise<any>;
      new (deps: any): T;
    };
    return new ctor(await ctor.createAsyncDeps(...args));
  }

  /** The current scene camera (changes when `setCamera` is called). */
  get camera(): PerspectiveCamera | OrthographicCamera {
    return this._camera;
  }

  protected get disposed(): boolean {
    return this.#disposed;
  }

  /** Replace the scene camera and rebuild the AA chains that bind it. */
  setCamera(camera: PerspectiveCamera | OrthographicCamera): void {
    this._camera = camera;
    this.#rebuildChains();
  }

  /** Swap the AA output chain (value-level: pipeline outputNode assignment). */
  setAA(mode: AAMode): void {
    if (mode === this.#aaMode) return;
    this.#aaMode = mode;
    this.renderPipeline.outputNode = this.#aaChains[mode];
    this.renderPipeline.needsUpdate = true;
  }

  /**
   * Set the interactive SSAA sample level (2^level samples per frame,
   * clamped to [0, SSAA_SAMPLE_LEVEL_MAX]). Value-level: sampleLevel is read
   * per render in updateBefore, so no rebuild and no pipeline swap.
   */
  setSSAASampleLevel(level: number): void {
    this.#ssaaLevel = Math.min(
      SSAA_SAMPLE_LEVEL_MAX,
      Math.max(0, Math.round(level)),
    );
    this.#ssaaNode.sampleLevel = this.#ssaaLevel;
  }

  /** Resize the drawing buffer (CSS sizing is the caller's concern). */
  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
  }

  /** Render one frame through the AA pipeline (never `renderer.render`). */
  protected renderFrame(): void {
    this.renderPipeline.render();
  }

  /** Create a camera of `type`; the orthographic frustum fits `aspect`. */
  protected createCamera(
    type: CameraType,
    aspect: number,
    fov: number,
  ): PerspectiveCamera | OrthographicCamera {
    return type === CameraType.orthographic
      ? new OrthographicCamera(-aspect, aspect, 1, -1, 0.01, 100)
      : new PerspectiveCamera(fov, aspect, 0.01, 100);
  }

  /** Narrow a screen camera to its orthographic form (flags differ per class). */
  protected isOrthographic(
    camera: PerspectiveCamera | OrthographicCamera,
  ): camera is OrthographicCamera {
    return (camera as OrthographicCamera).isOrthographicCamera === true;
  }

  /**
   * Fit an orthographic frustum so the unit-sphere clip fills the viewport,
   * touching the tighter axis (landscape → top/bottom, portrait → left/right).
   */
  protected applyOrthoFrustum(
    camera: OrthographicCamera,
    aspect: number,
  ): void {
    const halfHeight = aspect >= 1 ? 1 : 1 / aspect;
    const halfWidth = halfHeight * aspect;
    camera.left = -halfWidth;
    camera.right = halfWidth;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.zoom = 1;
    camera.updateProjectionMatrix();
  }

  /**
   * Render a capture and return it as a blob. Dimensions default to the
   * current viewport. Subclasses reshape the camera (`reshapeForCapture`) and
   * may post-process (`encodeCapture`).
   */
  async capture(options: CaptureOptions = {}): Promise<Blob> {
    const viewport = new Vector2();
    this.renderer.getSize(viewport);
    const width = Math.max(1, Math.round(options.width ?? viewport.width));
    const height = Math.max(1, Math.round(options.height ?? viewport.height));
    const mode = options.antiAliasing?.type ?? AAMode.fxaa;
    const level = options.antiAliasing?.level ?? SSAA_SAMPLE_LEVEL_CAPTURE;

    const restoreShape = this.reshapeForCapture(width, height);
    const raw = await this.renderCapture(width, height, mode, level);
    restoreShape();
    // Re-render the true view once the capture camera shape is restored.
    this.renderFrame();
    return this.encodeCapture(raw, width, height, options);
  }

  /** Reshape the camera for a `width`×`height` capture; returns a restore fn. */
  protected abstract reshapeForCapture(
    width: number,
    height: number,
  ): () => void;

  /** Save renderer AA/size state, render at `width`×`height`, return a PNG. */
  protected async renderCapture(
    width: number,
    height: number,
    mode: AAMode,
    level: number,
  ): Promise<Blob> {
    const prevSize = new Vector2();
    this.renderer.getSize(prevSize);
    const prevRatio = this.renderer.getPixelRatio();
    const prevMode = this.#aaMode;
    const prevLevel = this.#ssaaLevel;

    this.renderer.setDrawingBufferSize(width, height, 1);
    if (mode === AAMode.ssaa) this.setSSAASampleLevel(level);
    this.setAA(mode);
    this.renderFrame();

    const raw = await new Promise<Blob>((resolve, reject) => {
      this.renderer.domElement.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("capture failed"))),
        ImageFormat.png,
      );
    });

    this.renderer.setDrawingBufferSize(
      prevSize.width,
      prevSize.height,
      prevRatio,
    );
    this.#ssaaLevel = prevLevel;
    this.#ssaaNode.sampleLevel = prevLevel;
    this.setAA(prevMode);
    return raw;
  }

  /**
   * Post-process the raw PNG capture. Base implementation returns it as-is for
   * PNG, or re-encodes it into the requested format.
   */
  protected async encodeCapture(
    raw: Blob,
    width: number,
    height: number,
    options: CaptureOptions,
  ): Promise<Blob> {
    const format = options.format?.type ?? ImageFormat.png;
    const quality = options.format?.quality;
    if (format === ImageFormat.png && quality === undefined) return raw;

    const bitmap = await createImageBitmap(raw);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("capture encoding failed"))),
        format,
        quality,
      );
    });
  }

  /** Stop the render loop and release GPU resources. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.renderer.setAnimationLoop(null);
    this.renderer.domElement.remove();
    this.renderer.dispose();
  }

  #rebuildChains(): void {
    const scenePass = pass(this.scene, this._camera);
    this.#ssaaNode = ssaaPass(this.scene, this._camera);
    this.#ssaaNode.sampleLevel = this.#ssaaLevel;
    // HalfFloatType accumulation (PassNode) makes three's "unbiased" rounding
    // trick a no-op in practice, and its unequal per-sample weights visibly
    // fatten sub-pixel highlights. Equal weights keep them tight.
    this.#ssaaNode.unbiased = false;
    this.#aaChains = {
      [AAMode.off]: renderOutput(scenePass),
      [AAMode.fxaa]: fxaa(renderOutput(scenePass)),
      [AAMode.ssaa]: renderOutput(this.#ssaaNode),
    };
    this.renderPipeline.outputNode = this.#aaChains[this.#aaMode];
    this.renderPipeline.needsUpdate = true;
  }
}
