import {
  Color,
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
  type AAOptions,
  type CaptureOptions,
} from "./types";

/** fov matching the old pinhole model: ray dir (px,py,1), px,py ∈ [-1,1]. */
export const DEFAULT_FOV = 90;

/** Structural copy of an {@link AAOptions}; keeps internals immutable. */
function cloneAA(aa: AAOptions): AAOptions {
  if (aa.mode === AAMode.ssaa) return { mode: AAMode.ssaa, level: aa.level };
  if (aa.mode === AAMode.off) return { mode: AAMode.off };
  return { mode: AAMode.fxaa };
}

/** True when two {@link AAOptions} select the same chain and sample level. */
function sameAA(a: AAOptions, b: AAOptions): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === AAMode.ssaa && b.mode === AAMode.ssaa)
    return a.level === b.level;
  return true;
}

/** Dependencies produced by `prepareDeps` and consumed by the constructor. */
export interface RendererBaseDeps {
  container: HTMLElement;
  /** Already `init()`-ed WebGPU renderer. */
  renderer: WebGPURenderer;
}

/**
 * Shared renderer core: WebGPU renderer, scene, camera, and the AA
 * `RenderPipeline`. Construction is deferred — subclasses implement
 * `prepareDeps` (which creates and awaits the async deps) and a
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
  #aa: AAOptions = { mode: AAMode.fxaa };
  #disposed = false;

  /** Background color (linear working space); `scene.background` stays null so alpha survives. */
  protected readonly _backgroundColor = new Color(0xffffff);
  /** Background alpha in [0,1]; <1 lets the page show through the alpha canvas. */
  protected _backgroundAlpha = 0;

  /**
   * Create and await every object required to construct the renderer
   * synchronously. Subclasses narrow the argument list.
   */
  protected static async prepareRendererBaseDeps(
    container: HTMLElement,
  ): Promise<RendererBaseDeps> {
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
    this._camera = this.createCamera(CameraType.perspective, 1, DEFAULT_FOV);
    // One RenderPipeline, three prebuilt output chains hot-swapped via
    // outputNode (value-level; each chain compiles its quad program once, then
    // caches). All chains end in `renderOutput` (tone mapping + sRGB), so the
    // color transform stays off.
    this.renderPipeline = new RenderPipeline(this.renderer);
    this.renderPipeline.outputColorTransform = false;
    this.applyBackground();
    this.#rebuildChains();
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

  /** Current AA options (a copy; mutating it does not affect the renderer). */
  getAA(): AAOptions {
    return cloneAA(this.#aa);
  }

  /**
   * Set the AA options. Value-level: swaps the pipeline output chain when the
   * mode changes, and updates the SSAA node's sampleLevel when the level
   * changes — no rebuild.
   */
  setAA(options: AAOptions): void {
    const prev = this.#aa;
    if (sameAA(options, prev)) return;
    const next = cloneAA(options);
    this.#aa = next;
    if (next.mode === AAMode.ssaa) this.#ssaaNode.sampleLevel = next.level;
    if (next.mode !== prev.mode) {
      this.renderPipeline.outputNode = this.#aaChains[next.mode];
      this.renderPipeline.needsUpdate = true;
    }
  }

  /** Resize the drawing buffer (CSS sizing is the caller's concern). */
  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
  }

  /**
   * Set the scene background color+alpha (`color` is stored in linear working
   * space). Value-level: mutates the renderer clear state only. Alpha < 1
   * blends with the page behind the alpha canvas.
   */
  protected setBackgroundColor(color: Color, alpha: number): void {
    this._backgroundColor.copy(color);
    this._backgroundAlpha = Math.min(1, Math.max(0, alpha));
    this.applyBackground();
  }

  /**
   * Apply the stored background via the renderer clear color, keeping
   * `scene.background` null. A `Color`-shaped `scene.background` forces
   * `alpha = 1`, and a `backgroundNode` loses alpha, so the clear color is
   * the only alpha-preserving path.
   */
  protected applyBackground(): void {
    this.renderer.setClearColor(this._backgroundColor, this._backgroundAlpha);
    this.scene.background = null;
    this.renderer.domElement.style.background = "transparent";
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
    const aa = options.antiAliasing ?? { mode: AAMode.fxaa };

    const restoreShape = this.reshapeForCapture(width, height);
    const raw = await this.renderCapture(width, height, aa);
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
    aa: AAOptions,
  ): Promise<Blob> {
    const prevSize = new Vector2();
    this.renderer.getSize(prevSize);
    const prevRatio = this.renderer.getPixelRatio();
    const prevAA = this.getAA();

    this.renderer.setDrawingBufferSize(width, height, 1);
    this.setAA(aa);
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
    this.setAA(prevAA);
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
    const sceneTexture = scenePass.getTextureNode();
    this.#ssaaNode = ssaaPass(this.scene, this._camera);
    if (this.#aa.mode === AAMode.ssaa)
      this.#ssaaNode.sampleLevel = this.#aa.level;
    // HalfFloatType accumulation (PassNode) makes three's "unbiased" rounding
    // trick a no-op in practice, and its unequal per-sample weights visibly
    // fatten sub-pixel highlights. Equal weights keep them tight.
    this.#ssaaNode.unbiased = false;
    this.#aaChains = {
      [AAMode.off]: renderOutput(scenePass),
      // Keep `renderOutput` at the end of the chain: feeding it to FXAA makes
      // `convertToTexture` wrap it in a Render To Texture (RTT), and a nested
      // `renderOutput` renders black whenever `scene.background` is null
      // (clear-color path). Ending with `renderOutput` keeps every chain
      // RTT-free and preserves background alpha.
      [AAMode.fxaa]: renderOutput(fxaa(sceneTexture)),
      [AAMode.ssaa]: renderOutput(this.#ssaaNode),
    };
    this.renderPipeline.outputNode = this.#aaChains[this.#aa.mode];
    this.renderPipeline.needsUpdate = true;
  }
}
