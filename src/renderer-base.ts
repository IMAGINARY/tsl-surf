import {
  Color,
  OrthographicCamera,
  PerspectiveCamera,
  Scene,
  Vector2,
} from "three";
import {
  RenderPipeline,
  WebGPURenderer,
  type Node,
  type PassNode,
} from "three/webgpu";
import { pass, renderOutput } from "three/tsl";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ssaaPass } from "three/addons/tsl/display/SSAAPassNode.js";
import EventEmitter from "eventemitter3";
import type TypedEmitter from "typed-emitter";
import type { EventMap } from "typed-emitter";
import {
  AAMode,
  RendererType,
  type AAOptions,
  type CaptureOptions,
  type CaptureResult,
} from "./types";

/**
 * Events emitted by {@link RendererBase}. A plain `type` alias (not an
 * `interface`): type aliases get an implicit index signature, so this map
 * satisfies typed-emitter's `EventMap` constraint; interfaces do not.
 * Subclasses widen it by intersection, e.g.
 * `RendererBase<RendererEvents & { zoom: (z: number) => void }>`.
 */
export type RendererEvents = {
  /** Every animation tick, before the dirty check. */
  tick: () => void;
  /** Immediately before each real render. */
  beforeRender: () => void;
  /** Immediately after each real render. */
  afterRender: () => void;
};

/** fov matching the old pinhole model: ray dir (px,py,1), px,py ∈ [-1,1]. */
const DEFAULT_FOV = 90;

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

/** Pass nodes and per-mode output chains produced by `buildAAPasses`. */
interface AAPassSet {
  scenePass: PassNode;
  ssaaNode: ReturnType<typeof ssaaPass>;
  byMode: Record<AAMode, Node>;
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
export abstract class RendererBase<
  E extends EventMap = RendererEvents,
> extends (EventEmitter as unknown as {
  new <T extends EventMap>(): TypedEmitter<T>;
})<E> {
  readonly renderer: WebGPURenderer;
  /** The render pipeline driving all on-screen output — loop/capture must call `renderPipeline.render()`, never `renderer.render()`. */
  readonly renderPipeline: RenderPipeline;
  readonly scene: Scene;
  protected _camera: PerspectiveCamera | OrthographicCamera;

  #aaSet!: AAPassSet;
  #aa: AAOptions = { mode: AAMode.fxaa };
  #disposed = false;
  #needsRender = true;
  #running = false;

  /**
   * Mark the next loop tick as needing a frame. Ensures a single frame renders
   * on the next animation tick even when no continuous render is in progress.
   * An arrow field so it can be passed directly to `addEventListener`.
   */
  requestRender = (): void => {
    this.#needsRender = true;
  };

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
    forceWebGL = false,
  ): Promise<RendererBaseDeps> {
    // antialias:false — MSAA only smooths triangle edges, never the ray-traced
    // surface, and its 4× sample count conflicts with SSAAPassNode's internal
    // depth copy (WebGPU forbids 1×→4× texture copies). AA is handled by the
    // RenderPipeline. alpha:true so the page background shows through.
    // forceWebGL:true pins the WebGL2 backend instead of WebGPU (with
    // automatic fallback); it is a construction-time option.
    const renderer = new WebGPURenderer({
      antialias: false,
      alpha: true,
      forceWebGL,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(new Color(0xffffff), 0);
    container.appendChild(renderer.domElement);
    renderer.domElement.style.background = "transparent";
    await renderer.init();
    return { container, renderer };
  }

  protected constructor(deps: RendererBaseDeps) {
    super();
    this.renderer = deps.renderer;
    this.scene = new Scene();
    this._camera = new PerspectiveCamera(DEFAULT_FOV, 1, 0.01, 100);
    // One RenderPipeline, three prebuilt output chains hot-swapped via
    // outputNode (value-level; each chain compiles its quad program once, then
    // caches). All chains end in `renderOutput` (tone mapping + sRGB), so the
    // color transform stays off.
    this.renderPipeline = new RenderPipeline(this.renderer);
    this.renderPipeline.outputColorTransform = false;
    this.#aaSet = RendererBase.buildAAPasses(this.scene, this._camera);
    this.#applyOutputChain();
  }

  /** The current scene camera (changes when `setCamera` is called). */
  getCamera(): PerspectiveCamera | OrthographicCamera {
    return this._camera;
  }

  /**
   * Concrete GPU backend the `WebGPURenderer` resolved to after `init()`.
   * `webgl2` may be either an explicit `forceWebGL` selection or the automatic
   * fallback when WebGPU is unavailable; the caller distinguishes those.
   */
  getRendererType(): RendererType {
    const backend = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      isWebGLBackend?: boolean;
    };
    return backend.isWebGPUBackend === true
      ? RendererType.webgpu
      : RendererType.webgl2;
  }

  protected get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Replace the scene camera. Value-level: the AA pass nodes read their
   * `camera` reference every frame, so no chain rebuild is needed.
   */
  setCamera(camera: PerspectiveCamera | OrthographicCamera): void {
    this._camera = camera;
    this.#aaSet.scenePass.camera = camera;
    this.#aaSet.ssaaNode.camera = camera;
  }

  /** Current AA options (a copy; mutating it does not affect the renderer). */
  getAntiAliasing(): AAOptions {
    return cloneAA(this.#aa);
  }

  /**
   * Set the AA options. Value-level: swaps the pipeline output chain when the
   * mode changes, and updates the SSAA node's sampleLevel when the level
   * changes — no rebuild.
   */
  setAntiAliasing(options: AAOptions): void {
    const prev = this.#aa;
    if (sameAA(options, prev)) return;
    const next = cloneAA(options);
    this.#aa = next;
    if (next.mode === AAMode.ssaa)
      this.#aaSet.ssaaNode.sampleLevel = next.level;
    if (next.mode !== prev.mode) this.#applyOutputChain();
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
  public setBackgroundColor(color: Color): void {
    const opacity = this.getBackgroundOpacity();
    this.renderer.setClearColor(color, opacity);
  }

  public setBackgroundOpacity(opacity: number): void {
    const clampedOpacity = Math.min(1, Math.max(0, opacity));
    this.renderer.setClearAlpha(clampedOpacity);
  }

  public getBackgroundColor(): Color {
    const color = new Color();
    this.renderer.getClearColor(color);
    return color;
  }

  public getBackgroundOpacity(): number {
    return this.renderer.getClearAlpha();
  }

  /** Render one frame through the AA pipeline (never `renderer.render`). */
  protected renderFrame(): void {
    this.renderPipeline.render();
  }

  /**
   * Start the on-demand animation loop. `onTick` runs every tick (so
   * `TrackballControls` damping still advances), but the pipeline only renders
   * when a frame has been requested. Idempotent.
   */
  startRenderLoop(): void {
    if (this.#running) return;
    this.#running = true;
    this.renderer.setAnimationLoop(this.#tick);
  }

  /** Stop the animation loop entirely. */
  stopRenderLoop(): void {
    this.#running = false;
    this.renderer.setAnimationLoop(null);
  }

  /** True while the animation loop is installed. */
  get isRenderLoopRunning(): boolean {
    return this.#running;
  }

  #tick = (): void => {
    // Concrete-typed view: a generic `E` makes `Parameters<E["tick"]>` an
    // unresolved tuple, so the zero-arg emit call would not typecheck.
    const emit = this as unknown as TypedEmitter<RendererEvents>;
    emit.emit("tick");
    if (!this.#needsRender || this.#disposed) return;
    emit.emit("beforeRender");
    this.renderFrame();
    emit.emit("afterRender");
    this.#needsRender = false;
  };

  /**
   * Render a capture at the given dimensions and return it in the requested
   * format. Subclasses reshape the camera (`reshapeForCapture`). Never throws:
   * success and failure are both reported through {@link CaptureResult}. The
   * renderer state (camera shape, drawing-buffer size, AA) is always restored,
   * even when setup, rendering or encoding fails.
   */
  async capture(options: CaptureOptions): Promise<CaptureResult> {
    const width = Math.max(1, Math.round(options.width));
    const height = Math.max(1, Math.round(options.height));
    const aa = options.antiAliasing;
    const format = options.format;

    // Reject sizes the GPU cannot allocate before touching any renderer state:
    // attempting the render would otherwise emit a flood of backend validation
    // errors (and require restoring the camera/size afterwards).
    const maxDim = this.#maxTextureDimension();
    if (maxDim !== null && (width > maxDim || height > maxDim)) {
      return {
        ok: false,
        error: {
          type: "texture-limit",
          maxTextureDimension: maxDim,
          error: new RangeError(
            `capture size ${width}×${height} exceeds the GPU's maximum texture dimension (${maxDim}px)`,
          ),
        },
      };
    }

    const prevSize = new Vector2();
    this.renderer.getSize(prevSize);
    const prevRatio = this.renderer.getPixelRatio();
    const prevAA = this.getAntiAliasing();

    let restoreShape: (() => void) | null = null;
    let blobPromise: Promise<Blob> | null = null;
    let captureError: Error | null = null;
    try {
      restoreShape = this.reshapeForCapture(width, height);
      this.renderer.setDrawingBufferSize(width, height, 1);
      this.setAntiAliasing(aa);
      this.renderFrame();

      // Kick off the encode but do NOT await it yet: `toBlob` copies the
      // canvas bitmap synchronously and serializes it in parallel, so the
      // capture-sized buffer can be restored immediately and the compositor
      // never paints it (no visible resize flicker).
      blobPromise = new Promise<Blob>((resolve, reject) => {
        this.renderer.domElement.toBlob(
          (b) =>
            b
              ? resolve(b)
              : reject(
                  new Error(
                    "capture failed: the browser could not encode the image",
                  ),
                ),
          format.type,
          "quality" in format ? format.quality : undefined,
        );
      });
    } catch (e) {
      captureError = e instanceof Error ? e : new Error(String(e));
    }

    // Restore the pre-capture camera shape, drawing-buffer size and AA before
    // yielding (no `await` above), so the user never sees the capture buffer.
    // A failure here is reported on its own and takes precedence: the renderer
    // is left in the capture state and the caller may need to recover.
    let restoreError: Error | null = null;
    try {
      restoreShape?.();
      this.renderer.setDrawingBufferSize(
        prevSize.width,
        prevSize.height,
        prevRatio,
      );
      this.setAntiAliasing(prevAA);
      // Re-render the true view once the capture camera shape is restored.
      this.renderFrame();
    } catch (e) {
      restoreError = e instanceof Error ? e : new Error(String(e));
    }

    // Only now yield, to encode the already-copied bitmap.
    let image: Blob | null = null;
    let encodeError: Error | null = captureError;
    if (blobPromise) {
      try {
        image = await blobPromise;
      } catch (e) {
        encodeError = e instanceof Error ? e : new Error(String(e));
      }
    }

    if (restoreError) {
      return {
        ok: false,
        error: { type: "restore-failed", error: restoreError },
      };
    }
    if (encodeError || !image) {
      return {
        ok: false,
        error: {
          type: "encode-failed",
          error: encodeError ?? new Error("capture failed"),
        },
      };
    }
    return { ok: true, image };
  }

  /**
   * Largest square texture edge the active backend can allocate, or `null`
   * when it cannot be determined (a backend exposing neither a `GPUDevice` nor
   * a WebGL context). WebGPU and WebGL expose it differently, so both are
   * probed structurally — the renderer's own types hide the backend internals.
   */
  #maxTextureDimension(): number | null {
    const backend = this.renderer.backend as {
      device?: { limits?: { maxTextureDimension2D?: number } };
      gl?: WebGL2RenderingContext;
    };
    const gpu = backend.device?.limits?.maxTextureDimension2D;
    if (typeof gpu === "number") return gpu;
    if (backend.gl)
      return backend.gl.getParameter(backend.gl.MAX_TEXTURE_SIZE) as number;
    return null;
  }

  /** Reshape the camera for a `width`×`height` capture; returns a restore fn. */
  protected abstract reshapeForCapture(
    width: number,
    height: number,
  ): () => void;

  /** Stop the render loop and release GPU resources. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stopRenderLoop();
    this.removeAllListeners();
    this.renderer.domElement.remove();
    this.renderer.dispose();
  }

  /**
   * Build the pass nodes and the three prebuilt output chains (one per AA
   * mode) for `scene` and `camera`. Pure: the caller installs the result and
   * owns the pipeline wiring. Pass nodes track their camera reference per
   * frame, so a camera swap never needs a rebuild.
   */
  private static buildAAPasses(
    scene: Scene,
    camera: PerspectiveCamera | OrthographicCamera,
  ): AAPassSet {
    const scenePass = pass(scene, camera);
    const sceneTexture = scenePass.getTextureNode();
    const ssaaNode = ssaaPass(scene, camera);
    // HalfFloatType accumulation (PassNode) makes three's "unbiased" rounding
    // trick a no-op in practice, and its unequal per-sample weights visibly
    // fatten sub-pixel highlights. Equal weights keep them tight.
    ssaaNode.unbiased = false;
    return {
      scenePass,
      ssaaNode,
      byMode: {
        [AAMode.off]: renderOutput(scenePass),
        // Keep `renderOutput` at the end of the chain: feeding it to FXAA
        // makes `convertToTexture` wrap it in a Render To Texture (RTT), and a
        // nested `renderOutput` renders black whenever `scene.background` is
        // null (clear-color path). Ending with `renderOutput` keeps every
        // chain RTT-free and preserves background alpha.
        [AAMode.fxaa]: renderOutput(fxaa(sceneTexture)),
        [AAMode.ssaa]: renderOutput(ssaaNode),
      },
    };
  }

  /** Point the pipeline at the current AA mode's output chain. */
  #applyOutputChain(): void {
    this.renderPipeline.outputNode = this.#aaSet.byMode[this.#aa.mode];
    this.renderPipeline.needsUpdate = true;
  }
}
