import {
  AmbientLight,
  BoxGeometry,
  Color,
  DirectionalLight,
  LinearSRGBColorSpace,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
} from "three";
import type { Material } from "three";
import { uniform } from "three/tsl";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { CameraType } from "../rt/types";
import { ImplicitSurfaceNodeMaterial } from "../implicit-surface-node-material";
import {
  createMaterialPair,
  createShadingBackend,
  SurfacePhongMaterialProperties,
  type ShadingBackend,
  type SurfaceMaterialPair,
  type SurfaceMaterialProperties,
} from "../rt";
import { NodeType } from "../algorithm/interpolation";
import type { TSLNode } from "../expression/compile-tsl";
import { ParseError, ErrorCode } from "../expression/errors";
import {
  RendererBase,
  type RendererBaseDeps,
  type RendererEvents,
} from "../renderer-base";
import {
  analyzeSurface,
  isValidatedSurfaceEquation,
  validatedSurfaceEquation,
  type AnalyzedSurface,
  type ValidatedSurfaceEquation,
} from "./build";
import { AAMode } from "../types";
import { brand } from "../rt/types";
import { colorToCss, cssToColor } from "./utils";
import { paddingViewOffset, type Padding } from "./viewport";
import {
  BASIC_STATE_VERSION,
  validateBasicStateShape,
  type BasicRendererStateV1,
} from "./serialize";

/** Successful `setSurfaceEquation` result. */
export interface SetEquationSuccess {
  ok: true;
  /** Names of the free parameters found in the expression, in evaluation order. */
  parameters: string[];
}

/** Failed `setSurfaceEquation` result — the parse error and its position. */
export interface SetEquationFailure {
  ok: false;
  /** Machine-readable error code (see `ErrorCode`). */
  code: ErrorCode;
  /** Human-readable message; when `pos` is present it carries a caret snippet. */
  message: string;
  /** Zero-based offset of the failure in the source string, if known. */
  pos?: number;
  /** Zero-based offset just past the offending range; `[pos, end)` is the highlight span. */
  end?: number;
  /** The source string the error refers to, if known. */
  input?: string;
}

export type SetEquationResult = SetEquationSuccess | SetEquationFailure;

/** Successful `validateSurfaceEquation` result. */
export interface EquationValidationSuccess {
  ok: true;
  /** The same source string, branded as having parsed once. */
  equation: ValidatedSurfaceEquation;
}

export type EquationValidationResult =
  EquationValidationSuccess | SetEquationFailure;

/** Map a `ParseError` to the public failure shape. */
const parseFailure = (e: ParseError): SetEquationFailure => ({
  ok: false,
  code: e.code,
  message: e.message,
  pos: e.pos,
  end: e.end,
  input: e.input,
});

/** Fallback interpolation degree for non-polynomial expressions. */
const APPROX_DEGREE = 8;
/** Bisection runtime-loop bound. */
const MAX_ITERATIONS = 16;
/** Bisection early-stop tolerance. */
const TOLERANCE = 1e-4;

/** Initial camera distance before the first `setSize` fit. */
const INITIAL_DISTANCE = 2;

/**
 * Surface-scale range. Shared by {@link BasicRenderer.setScale}, the mouse-dolly
 * fold in `#onFrame`, and a UI slider (map it non-linearly across this range,
 * e.g. geometrically, so resolution is even over the ~3 decades).
 */
export const SCALE_MIN = 0.01;
export const SCALE_MAX = 10;

/** Fixed world-space radius of the directional light rig around the proxy. */
const LIGHT_RADIUS = 2.2;

/** Exclusive upper bound of the perspective fov, in degrees (180° is degenerate). */
const MAX_FOV = 180;
/** Margin kept below {@link MAX_FOV} so the fitted camera stays off the clip sphere. */
const FOV_EPSILON = 1e-3;

/**
 * jsurf Phong material/shading parameters. jsurf shades in raw
 * (un-gamma-corrected) space; three's stock Phong divides diffuse/ambient by π
 * (`BRDF_Lambert`) and uses a normalized Blinn-Phong specular BRDF. The rig
 * below folds these jsurf factors so the stock model reproduces jsurf's
 * `LightProducts` (see the compensation comments at each use site).
 */
const JSURF_DIFFUSE_INTENSITY = 0.8;
const JSURF_AMBIENT_INTENSITY = 0.4;
const JSURF_SPECULAR_INTENSITY = 0.5;
const JSURF_SHININESS = 30;

/**
 * jsurf's enabled lights as world-space directions and intensities. Positions
 * point toward the light; the renderer places a `DirectionalLight` along each
 * direction.
 */
const DIRECTIONAL_LIGHTS: {
  dir: [number, number, number];
  intensity: number;
}[] = [
  { dir: [-100, 100, 100], intensity: 0.7 },
  { dir: [100, 100, 100], intensity: 0.5 },
  { dir: [0, -100, 100], intensity: 0.3 },
];

/**
 * Stock `MeshPhongNodeMaterial` specular color matching jsurf's specular
 * product. jsurf adds `specularIntensity · lightIntensity · dotNH^s`; three
 * adds `dotNL · (π·I·diffuse) · F_schlick·0.25·(s/2+1)/π·dotNH^s · specular`.
 * Setting `specular = specularIntensity / (diffuseIntensity · (s/2+1))`
 * cancels the normalized BRDF and the folded light scale (the `F_schlick` and
 * `dotNL` factors are ≈1 at the highlight).
 */
const SPECULAR_COLOR = JSURF_SPECULAR_INTENSITY / (JSURF_DIFFUSE_INTENSITY * 4);

/**
 * Construction options for {@link BasicRenderer}. Colors are three.js `Color`
 * values in linear working space (build them with `cssToColor`); `rotation` is
 * a three.js `Quaternion`. Both are treated as opaque.
 */
export interface BasicRendererOptions {
  equation: string;
  parameters: Record<string, number>;
  /** Color of the positive (`F > 0`) side. */
  positiveColor: Color;
  /** Color of the negative (`F < 0`) side. */
  negativeColor: Color;
  /** Positive/negative opacity in [0, 1], shared by both sides. */
  opacity: number;
  bgColor: Color;
  bgOpacity: number;
  /** Camera fov in degrees in `[0, 180)`; 0 selects the orthographic camera. */
  fov: number;
  scale: number;
  rotation: Quaternion;
}

/**
 * Default {@link BasicRendererOptions}. Colors are jsurf's
 * `front_material_color` / `back_material_color`, stored as canonical sRGB
 * (linear working space in memory; the renderer converts to jsurf's raw
 * display space internally). jsurf stores its zoom as a base-10 exponent
 * (`surface_transform` scale `10^scale_factor`); the basic renderer's zoom is
 * the reciprocal surface scale, so `10^-scale_factor`.
 */
const DEFAULT_BASIC_RENDERER_OPTIONS: BasicRendererOptions = {
  equation: "x^2+y^2+z^2+2*x*y*z-1",
  parameters: {},
  positiveColor: new Color("#b43a24"),
  negativeColor: new Color("#ffcc66"),
  opacity: 1,
  bgColor: new Color("white"),
  bgOpacity: 0,
  fov: 0,
  // jsurf `scale_factor = 0.64`; the basic renderer's zoom is the reciprocal
  // of jsurf's `10^scale_factor` surface transform.
  scale: Math.pow(10, -0.64),
  rotation: new Quaternion(),
};

/** Async deps for {@link BasicRenderer}: shared base deps + basic scene setup. */
interface BasicRendererDeps {
  options: BasicRendererOptions;
  material: SurfaceMaterialPair<SurfaceMaterialProperties>;
}

/**
 * Events emitted by {@link BasicRenderer} in addition to the base
 * {@link RendererEvents}: `scale` on every scale change (API or mouse dolly) and
 * `rotate` on every surface-rotation change (API or drag/inertia). The event
 * payloads are clones; listeners must not retain the renderer's live objects.
 */
export type BasicRendererEvents = RendererEvents & {
  scale: (scale: number) => void;
  rotate: (rotation: Quaternion) => void;
};

/** Recursively readonly view of `T`; functions (methods) pass through. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[]
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

const validatedStateBrand: unique symbol = Symbol(
  "tsl-surf/ValidatedBasicRendererState",
);

/**
 * A renderer state that passed {@link BasicRenderer.validateState}: the
 * equation is branded as parsed, the colors/rotation are three.js objects, and
 * the reference fields are deep-readonly. Runtime-stamped with a private
 * symbol; only `validateState`/`getState` mint it.
 */
export interface ValidatedBasicRendererStateV1 {
  readonly version: "1";
  readonly equation: ValidatedSurfaceEquation;
  readonly parameters: DeepReadonly<Record<string, number>>;
  readonly positiveColor: DeepReadonly<Color>;
  readonly negativeColor: DeepReadonly<Color>;
  readonly opacity: number;
  readonly backgroundColor: DeepReadonly<Color>;
  readonly backgroundOpacity: number;
  readonly fov: number;
  readonly scale: number;
  readonly rotation: DeepReadonly<Quaternion>;
  readonly [validatedStateBrand]: true;
}

/** Discriminated union of every validated state (only v1 today). */
export type ValidatedBasicRendererState = ValidatedBasicRendererStateV1;

/** Failure of {@link BasicRenderer.validateState} / {@link BasicRenderer.import}. */
export interface StateValidationFailure {
  ok: false;
  /** `json` for malformed input text; the rest mirror the validation stage. */
  reason: "json" | "version" | "schema" | "equation";
  message: string;
  /** Parse error fields, present when `reason` is `equation`. */
  code?: ErrorCode;
  pos?: number;
  end?: number;
  input?: string;
}

/** Result of {@link BasicRenderer.validateState}. */
export type StateValidationResult =
  { ok: true; state: ValidatedBasicRendererState } | StateValidationFailure;

/** Result of {@link BasicRenderer.import}. */
export type StateImportResult = { ok: true } | StateValidationFailure;

/** Initial parameter value convention (matches the app's parameter panel). */
function defaultParameterValue(name: string): number {
  return name === "a" ? 1 : 0.5;
}

/** Clamp a fov to the supported `[0, 180)` range; non-finite input falls back to 0. */
function clampFov(fov: number): number {
  if (!Number.isFinite(fov)) return 0;
  return Math.min(Math.max(0, fov), MAX_FOV - FOV_EPSILON);
}

/**
 * jsurf shades in raw (un-gamma-corrected) display space, so the material
 * uniforms and the (linear-output) framebuffer hold sRGB-encoded values, while
 * the public API and serialized state use canonical linear working space.
 * These convert between the two at the boundary, keeping the state format
 * independent of the lighting model.
 */
function toRawDisplay(color: Color): Color {
  return color.clone().convertLinearToSRGB();
}
function fromRawDisplay(color: Color): Color {
  return color.clone().convertSRGBToLinear();
}

/**
 * A self-contained implicit-surface renderer with a small public API. It
 * builds its own Three.js scene (box proxy + jsurf light rig) through
 * {@link RendererBase} — same ray-tracing parts, stock lighting and AA render
 * pipeline — and adds the single-surface ergonomics: a mutable equation,
 * parameter uniforms, positive/negative colors, surface scale/rotation, an on-demand
 * render loop, and image capture.
 *
 * Interaction (rotate / scale, mouse and touch, with inertia) is delegated to
 * three's pointer-event-based `TrackballControls`, which drives a parentless
 * interaction camera: dragging rotates the proxy geometry (the surface) while
 * the render camera stays fixed, so the world-anchored light rig sweeps across
 * the surface. The render camera's frustum is fitted so the unit-sphere clip
 * fills the viewport. (ScreenRenderer instead orbits its render camera.)
 */
export class BasicRenderer extends RendererBase<BasicRendererEvents> {
  #controls: TrackballControls;
  readonly #material: SurfaceMaterialPair<SurfaceMaterialProperties>;
  readonly #shading: ShadingBackend<SurfaceMaterialProperties>;
  readonly #scaleU: UniformNode<"float", number>;
  readonly #toleranceU: UniformNode<"float", number>;
  #mesh: Mesh<BoxGeometry, Material>;
  #ambient: AmbientLight;
  /**
   * Parentless perspective camera that `TrackballControls` drives. Never
   * rendered: dragging rotates the proxy geometry (the surface) while the
   * render camera stays fixed, so the world-anchored light rig sweeps across
   * the surface.
   */
  readonly #controlCamera: PerspectiveCamera;

  #paramUniforms = new Map<string, UniformNode<"float", number>>();
  #paramValues = new Map<string, number>();
  #analyzed: AnalyzedSurface;
  #equation: ValidatedSurfaceEquation;
  #currentMaterial?: ImplicitSurfaceNodeMaterial<
    ShadingBackend<SurfaceMaterialProperties>
  >;
  #cameraType: CameraType;
  #fov: number;
  #viewportWidth = 1;
  #viewportHeight = 1;
  /** Surface inset in CSS pixels, sampled from the wrapper's padding. */
  #padding: Padding = { left: 0, right: 0, top: 0, bottom: 0 };
  /** Camera distance that makes the clip sphere touch the tight viewport axis. */
  #fitDistance = INITIAL_DISTANCE;

  protected static async prepareBasicRendererDeps(
    container: HTMLElement,
    options: Partial<BasicRendererOptions> = {},
  ): Promise<{ deps: BasicRendererDeps; superDeps: RendererBaseDeps }> {
    const superDeps = await super.prepareRendererBaseDeps(container);
    // jsurf shades in raw (un-gamma-corrected) space and writes the result
    // verbatim. Three's default pipeline sRGB-encodes the linear framebuffer;
    // output raw/linear here so the shaded values match jsurf's bytes. Set
    // before the AA passes build (they capture the output color space).
    superDeps.renderer.outputColorSpace = LinearSRGBColorSpace;

    const optionsWithDefault: BasicRendererOptions = {
      ...DEFAULT_BASIC_RENDERER_OPTIONS,
      ...options,
    };

    const { positiveColor, negativeColor, opacity } = optionsWithDefault;

    // The positive side is where F > 0 (front = ∇F side); negative is F < 0.
    // The basic UI exposes only color/opacity, but the surface is lit with
    // jsurf's Phong model — the stock Phong BRDF differs from jsurf's, so the
    // specular color folds jsurf's `specular_intensity` (see SPECULAR_COLOR).
    const material = createMaterialPair("phong");
    const front = material.front as SurfacePhongMaterialProperties;
    const back = material.back as SurfacePhongMaterialProperties;
    // Uniforms hold jsurf's raw display-space values; the API/state colors are
    // canonical linear (see `toRawDisplay`).
    front.color.value.copy(toRawDisplay(positiveColor));
    front.specular.value.setRGB(
      SPECULAR_COLOR,
      SPECULAR_COLOR,
      SPECULAR_COLOR,
      LinearSRGBColorSpace,
    );
    front.shininess.value = JSURF_SHININESS;
    front.opacity.value = opacity;
    back.color.value.copy(toRawDisplay(negativeColor));
    back.specular.value.setRGB(
      SPECULAR_COLOR,
      SPECULAR_COLOR,
      SPECULAR_COLOR,
      LinearSRGBColorSpace,
    );
    back.shininess.value = JSURF_SHININESS;
    back.opacity.value = opacity;

    const deps: BasicRendererDeps = {
      options: optionsWithDefault,
      material,
    };
    return { deps, superDeps };
  }

  protected constructor(deps: BasicRendererDeps, superDeps: RendererBaseDeps) {
    super(superDeps);

    const { options, material } = deps;
    const { container } = superDeps;

    this.#material = material;
    this.#shading = createShadingBackend("phong");
    this.#fov = clampFov(options.fov);
    this.#cameraType =
      this.#fov > 0 ? CameraType.perspective : CameraType.orthographic;
    if (this.#cameraType !== CameraType.perspective)
      this.setCamera(this.#createCamera(this.#cameraType, 1, this.#fov));
    this.#resetRenderCameraPose();
    this.#analyzed = analyzeSurface(options.equation, APPROX_DEGREE);
    this.#equation = validatedSurfaceEquation(options.equation);

    for (const [name, value] of Object.entries(options.parameters))
      this.#paramValues.set(name, value);

    this.#scaleU = uniform(options.scale);
    this.#toleranceU = uniform(TOLERANCE);

    this.#mesh = new Mesh(new BoxGeometry(2, 2, 2));
    // No real `normal` attribute on the proxy box: stock lit materials would
    // add their screen-space specular-AA term, whose derivatives are undefined
    // inside the non-uniform DFS loop (see renderer.ts / AGENTS.md).
    this.#mesh.geometry.deleteAttribute("normal");
    this.scene.add(this.#mesh);

    // jsurf initial light rig (value-level color/position edits, no rebuild).
    // The stock Phong model divides diffuse by π (`BRDF_Lambert`), so the
    // directional color folds jsurf's `intensity · diffuseIntensity` scaled by
    // π to reproduce jsurf's `diffuseProduct`.
    DIRECTIONAL_LIGHTS.map((spec) => {
      const intensity =
        Math.PI * spec.intensity * JSURF_DIFFUSE_INTENSITY;
      const light = new DirectionalLight(
        new Color(intensity, intensity, intensity),
      );
      const len = Math.hypot(...spec.dir) || 1;
      light.position.set(
        (spec.dir[0] / len) * LIGHT_RADIUS,
        (spec.dir[1] / len) * LIGHT_RADIUS,
        (spec.dir[2] / len) * LIGHT_RADIUS,
      );
      this.scene.add(light, light.target);
      return light;
    });
    // jsurf's ambient term is `color · ambientIntensity`; the stock Phong
    // ambient is `ambientColor · color / π`, so scale by π.
    const ambient = Math.PI * JSURF_AMBIENT_INTENSITY;
    this.#ambient = new AmbientLight(new Color(ambient, ambient, ambient));
    this.scene.add(this.#ambient);

    this.#controlCamera = new PerspectiveCamera(90, 1, 0.01, 100);
    this.#controlCamera.position.set(0, 0, INITIAL_DISTANCE);
    this.#controls = new TrackballControls(
      this.#controlCamera,
      this.renderer.domElement,
    );
    this.#controls.target.set(0, 0, 0);
    // Rotation only: TrackballControls' dolly is folded into the surface-scale
    // uniform (see #onFrame) so the clip sphere keeps filling the viewport;
    // panning would move the clip sphere off-center. Damping (inertia) is on
    // by default.
    this.#controls.noPan = true;
    this.#controls.addEventListener("change", this.#onControlChange);

    this.setAntiAliasing({ mode: AAMode.fxaa });
    this.setRotation(options.rotation);

    // The app styles its canvas via CSS; the bare canvas would otherwise take
    // its drawing-buffer size (× devicePixelRatio) as its CSS size and overflow
    // the container. Pin it to the padding box of the wrapper (absolute + 100%
    // — a canvas is a replaced element, so `inset: 0` alone does not stretch
    // it) so it fills the whole element even when the wrapper has padding (the
    // padding only insets the surface via `setPadding`, never the canvas).
    const canvas = this.renderer.domElement;
    canvas.style.display = "block";
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";

    this.setBackgroundColor(options.bgColor);
    this.setBackgroundOpacity(options.bgOpacity);
    this.#rebuild(this.#analyzed);
    this.setSize(container.clientWidth, container.clientHeight);
    this.on("tick", this.#onFrame);
    this.startRenderLoop();
    this.requestRender();
  }

  static async createBasicRenderer(
    ...args: Parameters<(typeof BasicRenderer)["prepareBasicRendererDeps"]>
  ): Promise<BasicRenderer> {
    const { deps, superDeps } = await this.prepareBasicRendererDeps(...args);
    return new BasicRenderer(deps, superDeps);
  }

  // --- surface equation -----------------------------------------------------

  /**
   * Parse and analyze `equation` without touching the rendered surface. Cheap
   * enough to run on every keystroke; the returned equation is the brand
   * `setValidatedSurfaceEquation` accepts. On failure the rendered surface and
   * the current source are left untouched; the parse error is returned.
   */
  validateSurfaceEquation(equation: string): EquationValidationResult {
    try {
      // Parse the source verbatim (no trim): the parser tolerates surrounding
      // whitespace, and error offsets stay aligned with the value the UI
      // highlights.
      analyzeSurface(equation, APPROX_DEGREE);
      return { ok: true, equation: validatedSurfaceEquation(equation) };
    } catch (e) {
      if (e instanceof ParseError) return parseFailure(e);
      throw e;
    }
  }

  /**
   * Build and compile the surface for an already-validated equation. Re-parses
   * (analysis is cheap); a failure here is fatal — the brand guarantees the
   * source parsed once, so a thrown `ParseError` means a forged/corrupt brand.
   */
  setValidatedSurfaceEquation(equation: ValidatedSurfaceEquation): string[] {
    if (!isValidatedSurfaceEquation(equation))
      throw new Error("setValidatedSurfaceEquation: forged equation brand");
    let analyzed: AnalyzedSurface;
    try {
      analyzed = analyzeSurface(equation.equation, APPROX_DEGREE);
    } catch (e) {
      if (e instanceof ParseError)
        throw new Error(
          "setValidatedSurfaceEquation: branded equation failed to parse " +
            "(forged brand?)",
          { cause: e },
        );
      throw e;
    }
    this.#rebuild(analyzed);
    this.#equation = equation;
    this.requestRender();
    return analyzed.params;
  }

  /**
   * Set the surface expression `f(x, y, z) = 0`. On success the shader is
   * rebuilt and the free parameter names are returned; on failure the current
   * surface is kept and the parse error (with position) is returned. Thin
   * wrapper over `validateSurfaceEquation` + `setValidatedSurfaceEquation`.
   */
  setSurfaceEquation(source: string): SetEquationResult {
    const v = this.validateSurfaceEquation(source);
    if (!v.ok) return v;
    return {
      ok: true,
      parameters: this.setValidatedSurfaceEquation(v.equation),
    };
  }

  /** The current surface expression source. */
  getSurfaceEquation(): string {
    return this.#equation.equation;
  }

  /** The current source, branded as validated. */
  getValidatedSurfaceEquation(): ValidatedSurfaceEquation {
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
    this.requestRender();
  }

  // --- materials ------------------------------------------------------------

  /**
   * Positive-side color (`F > 0`), linear working space; the returned `Color`
   * is a clone.
   */
  getPositiveColor(): Color {
    return fromRawDisplay(this.#material.front.color.value);
  }

  /** Set the positive-side (`F > 0`) color; opacity is set via `setOpacity`. */
  setPositiveColor(color: Color): void {
    this.#material.front.color.value.copy(toRawDisplay(color));
    this.requestRender();
  }

  /**
   * Negative-side color (`F < 0`), linear working space; the returned `Color`
   * is a clone.
   */
  getNegativeColor(): Color {
    return fromRawDisplay(this.#material.back.color.value);
  }

  /** Set the negative-side (`F < 0`) color; opacity is set via `setOpacity`. */
  setNegativeColor(color: Color): void {
    this.#material.back.color.value.copy(toRawDisplay(color));
    this.requestRender();
  }

  /** Surface opacity in [0, 1]; shared by the positive and negative sides. */
  getOpacity(): number {
    return this.#material.front.opacity.value;
  }

  /** Set the surface opacity (clamped to [0, 1]); independent of the colors. */
  setOpacity(opacity: number): void {
    const clampedOpacity = Math.max(0, Math.min(opacity, 1));
    this.#material.front.opacity.value = clampedOpacity;
    this.#material.back.opacity.value = clampedOpacity;
    this.requestRender();
  }

  /** Set the scene background color (linear working space). */
  setBackgroundColor(color: Color) {
    super.setBackgroundColor(toRawDisplay(color));
    this.requestRender();
  }

  /** Scene background color (linear working space); the returned `Color` is a clone. */
  getBackgroundColor(): Color {
    return fromRawDisplay(super.getBackgroundColor());
  }

  /** Set the background opacity in [0, 1]; independent of the color. */
  setBackgroundOpacity(opacity: number) {
    super.setBackgroundOpacity(opacity);
    this.requestRender();
  }

  // --- view -----------------------------------------------------------------

  /** Surface scale (evaluates `f(point / scale)`). */
  getScale(): number {
    return this.#scaleU.value;
  }

  setScale(scale: number): void {
    this.#scaleU.value = Math.min(SCALE_MAX, Math.max(SCALE_MIN, scale));
    this.emit("scale", this.#scaleU.value);
    this.requestRender();
  }

  /** Surface rotation (a three.js `Quaternion`; the returned value is a clone). */
  getRotation(): Quaternion {
    return this.#mesh.quaternion.clone();
  }

  /**
   * Set the surface rotation: the quaternion (normalized) is written to the
   * proxy geometry, so the fixed, world-anchored light rig illuminates a
   * rotating surface. The interaction camera is synced to the inverse pose so
   * the next drag continues from here.
   */
  setRotation(rotation: Quaternion): void {
    const q = rotation.clone().normalize();
    this.#mesh.quaternion.copy(q);
    // mesh = control.quaternion⁻¹ must hold after syncing.
    const control = q.clone().invert();
    const distance = this.#fitDistance || INITIAL_DISTANCE;
    this.#controlCamera.position
      .copy(new Vector3(0, 0, distance).applyQuaternion(control))
      .setLength(distance);
    this.#controlCamera.up.copy(new Vector3(0, 1, 0).applyQuaternion(control));
    this.#controlCamera.lookAt(0, 0, 0);
    this.#controls.update();
    this.emit("rotate", this.#mesh.quaternion.clone());
    this.requestRender();
  }

  // --- sizing ---------------------------------------------------------------

  /**
   * Resize to `width` × `height` CSS pixels and re-fit the camera so the
   * unit-sphere clip fills the viewport, touching the boundary on the two
   * tight sides (top/bottom for landscape, left/right for portrait).
   */
  setSize(width: number, height: number): void {
    this.#viewportWidth = Math.max(1, Math.round(width));
    this.#viewportHeight = Math.max(1, Math.round(height));
    this.renderer.setSize(this.#viewportWidth, this.#viewportHeight, false);
    this.#applyProjection();
    this.#applyFit();
    // TrackballControls caches the element's screen metrics (used by its
    // mouse-rotation math) at construction/handleResize; refresh them whenever
    // the size changes, otherwise it was built against a zero-size container.
    this.#controls.handleResize();
    // renderer.setSize() cleared the drawing buffer. Render a frame
    // synchronously to fill it. Avoid flicker on resize.
    this.renderFrame();
    this.requestRender();
  }

  /**
   * Inset the rendered surface by `left`/`right`/`top`/`bottom` CSS pixels —
   * e.g. the computed padding of the {@link BasicUI} wrapper. The canvas still
   * fills the whole wrapper; only the surface (clip sphere) is scaled into the
   * inner rectangle, leaving the renderer background around it. Value-level:
   * no shader rebuild. Idempotent, so a per-frame caller is cheap.
   */
  setPadding(left: number, right: number, top: number, bottom: number): void {
    if (
      left === this.#padding.left &&
      right === this.#padding.right &&
      top === this.#padding.top &&
      bottom === this.#padding.bottom
    )
      return;
    this.#padding = { left, right, top, bottom };
    this.#applyPadding();
    this.requestRender();
  }

  /** Camera vertical field of view in degrees in `[0, 180)`; 0 means orthographic. */
  getCameraFov(): number {
    return this.#fov;
  }

  /**
   * Set the camera field of view, clamped to `[0, 180)`. A value of 0 switches
   * to an orthographic camera; a positive value switches to (or updates) a
   * perspective camera. The clip sphere stays as large as possible: the camera
   * is refitted to a distance of `1 / sin(fov / 2)`.
   *
   * As fov approaches 180° that distance approaches the unit clip sphere (the
   * scene bound). Two consequences: the viewport corners subtend a slightly
   * wider angle than the edge midpoints, so at extreme fov they look past the
   * sphere and show background wedges; and a surface lying exactly on the clip
   * sphere is numerically degenerate at any fov. Keep surfaces strictly inside
   * the clip.
   */
  setCameraFov(fov: number): void {
    const next = clampFov(fov);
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
    this.requestRender();
  }

  // --- state ----------------------------------------------------------------

  /** Snapshot the public state as a validated, deep-readonly value. */
  getState(): ValidatedBasicRendererState {
    return brand(
      {
        version: BASIC_STATE_VERSION,
        equation: this.#equation,
        parameters: { ...this.getParameters() },
        positiveColor: this.getPositiveColor(),
        negativeColor: this.getNegativeColor(),
        opacity: this.getOpacity(),
        backgroundColor: this.getBackgroundColor(),
        backgroundOpacity: this.getBackgroundOpacity(),
        fov: this.#fov,
        scale: this.getScale(),
        rotation: this.getRotation(),
      },
      validatedStateBrand,
    );
  }

  /**
   * Validate an untrusted wire document into a
   * {@link ValidatedBasicRendererState}. Static and pure: `base` supplies
   * "keep current" values for absent optional fields (pass `getState()` from
   * {@link BasicRenderer.import}); without it, defaults are used. Throws
   * nothing — failures are returned.
   */
  static validateState(
    value: unknown,
    base?: ValidatedBasicRendererState,
  ): StateValidationResult {
    const shape = validateBasicStateShape(value);
    if (!shape.ok) return shape;
    const partial = shape.state;

    const equationSource =
      partial.equation ??
      base?.equation.equation ??
      DEFAULT_BASIC_RENDERER_OPTIONS.equation;
    let equation: ValidatedSurfaceEquation;
    try {
      analyzeSurface(equationSource, APPROX_DEGREE);
      equation = validatedSurfaceEquation(equationSource);
    } catch (e) {
      if (e instanceof ParseError)
        return { ...parseFailure(e), reason: "equation" };
      throw e;
    }

    const parameters =
      partial.parameters ??
      (base
        ? { ...base.parameters }
        : { ...DEFAULT_BASIC_RENDERER_OPTIONS.parameters });
    const positiveColor = partial.positiveColor
      ? cssToColor(partial.positiveColor)
      : (
          base?.positiveColor ?? DEFAULT_BASIC_RENDERER_OPTIONS.positiveColor
        ).clone();
    const negativeColor = partial.negativeColor
      ? cssToColor(partial.negativeColor)
      : (
          base?.negativeColor ?? DEFAULT_BASIC_RENDERER_OPTIONS.negativeColor
        ).clone();
    const backgroundColor = partial.backgroundColor
      ? cssToColor(partial.backgroundColor)
      : (
          base?.backgroundColor ?? DEFAULT_BASIC_RENDERER_OPTIONS.bgColor
        ).clone();
    const rotation = partial.rotation
      ? new Quaternion(
          partial.rotation.x,
          partial.rotation.y,
          partial.rotation.z,
          partial.rotation.w,
        )
      : (base?.rotation ?? DEFAULT_BASIC_RENDERER_OPTIONS.rotation).clone();

    return {
      ok: true,
      state: brand(
        {
          version: BASIC_STATE_VERSION,
          equation,
          parameters,
          positiveColor,
          negativeColor,
          opacity:
            partial.opacity ??
            base?.opacity ??
            DEFAULT_BASIC_RENDERER_OPTIONS.opacity,
          backgroundColor,
          backgroundOpacity:
            partial.backgroundOpacity ??
            base?.backgroundOpacity ??
            DEFAULT_BASIC_RENDERER_OPTIONS.bgOpacity,
          fov: partial.fov ?? base?.fov ?? DEFAULT_BASIC_RENDERER_OPTIONS.fov,
          scale:
            partial.scale ??
            base?.scale ??
            DEFAULT_BASIC_RENDERER_OPTIONS.scale,
          rotation,
        },
        validatedStateBrand,
      ),
    };
  }

  /**
   * Apply a validated state. Never throws and reports nothing: the brand
   * guarantees validity, so there is no failure path. A throw here is a
   * programmer bug (forged brand), i.e. fatal.
   */
  setState(state: ValidatedBasicRendererState): void {
    // Seed #paramValues first so the equation rebuild below picks up values
    // for parameters that the new expression introduces.
    this.#paramValues = new Map(
      Object.entries(state.parameters).filter(([, value]) =>
        Number.isFinite(value),
      ),
    );
    this.setParameters(state.parameters);
    this.setPositiveColor(state.positiveColor);
    this.setNegativeColor(state.negativeColor);
    this.setOpacity(state.opacity);
    this.setBackgroundColor(state.backgroundColor);
    this.setBackgroundOpacity(state.backgroundOpacity);
    this.setScale(state.scale);

    // Structural: equation + camera type/fov, one coordinated material rebuild.
    const fov = clampFov(state.fov);
    const cameraType =
      fov > 0 ? CameraType.perspective : CameraType.orthographic;
    this.#fov = fov;
    if (cameraType !== this.#cameraType) {
      this.#cameraType = cameraType;
      this.#swapCamera();
    }
    const analyzed = analyzeSurface(state.equation.equation, APPROX_DEGREE);
    this.#equation = state.equation;
    this.#rebuild(analyzed);
    this.#applyProjection();
    this.#applyFit();

    this.setRotation(state.rotation);
    this.requestRender();
  }

  /** Serialize the current state to a versioned JSON document. */
  export(): string {
    return JSON.stringify(this.#toWireState(this.getState()));
  }

  /**
   * Parse, validate and apply a JSON document. Atomic: the renderer is
   * untouched on any failure. Absent optional fields keep the current value.
   */
  import(text: string): StateImportResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return {
        ok: false,
        reason: "json",
        message: `invalid JSON: ${(e as Error).message}`,
      };
    }
    const result = BasicRenderer.validateState(parsed, this.getState());
    if (!result.ok) return result;
    this.setState(result.state);
    return { ok: true };
  }

  #toWireState(state: ValidatedBasicRendererState): BasicRendererStateV1 {
    return {
      version: state.version,
      equation: state.equation.equation,
      parameters: { ...state.parameters },
      positiveColor: colorToCss(state.positiveColor),
      negativeColor: colorToCss(state.negativeColor),
      opacity: state.opacity,
      backgroundColor: colorToCss(state.backgroundColor),
      backgroundOpacity: state.backgroundOpacity,
      fov: state.fov,
      scale: state.scale,
      rotation: {
        w: state.rotation.w,
        x: state.rotation.x,
        y: state.rotation.y,
        z: state.rotation.z,
      },
    };
  }

  // --- capture --------------------------------------------------------------

  protected reshapeForCapture(width: number, height: number): () => void {
    const prevWidth = this.#viewportWidth;
    const prevHeight = this.#viewportHeight;
    const prevPadding = this.#padding;
    this.#viewportWidth = Math.max(1, Math.round(width));
    this.#viewportHeight = Math.max(1, Math.round(height));
    // Captures show the surface filling the frame, never the on-screen inset.
    this.#padding = { left: 0, right: 0, top: 0, bottom: 0 };
    this.#applyProjection();
    this.#applyFit();
    this.#controls.handleResize();
    return () => {
      this.#viewportWidth = prevWidth;
      this.#viewportHeight = prevHeight;
      this.#padding = prevPadding;
      this.#applyProjection();
      this.#applyFit();
      this.#controls.handleResize();
    };
  }

  /** Stop the render loop and release GPU resources. */
  dispose(): void {
    if (this.disposed) return;
    this.#controls.dispose();
    this.#currentMaterial?.dispose();
    super.dispose();
  }

  // --- internals ------------------------------------------------------------

  /** Dragging the interaction camera rotates the proxy geometry (the surface). */
  #onControlChange = (): void => {
    this.#mesh.quaternion.copy(this.#controlCamera.quaternion).invert();
    this.emit("rotate", this.#mesh.quaternion.clone());
    this.requestRender();
  };

  #onFrame = (): void => {
    this.#controls.update();
    // Fold the interaction camera's dolly into the surface-scale uniform and
    // restore its fitted distance, so the render camera never moves for scale
    // and the light rig keeps its distance to the surface.
    const distance = this.#controlCamera.position.length();
    if (Math.abs(distance - this.#fitDistance) > 1e-4) {
      this.#scaleU.value = Math.min(
        SCALE_MAX,
        Math.max(
          SCALE_MIN,
          this.#scaleU.value * (this.#fitDistance / distance),
        ),
      );
      this.#controlCamera.position.setLength(this.#fitDistance);
      this.emit("scale", this.#scaleU.value);
      this.requestRender();
    }
  };

  #viewportAspect(): number {
    return this.#viewportHeight > 0
      ? this.#viewportWidth / this.#viewportHeight
      : 1;
  }

  /** Write the current projection into the camera (no fit). */
  #applyProjection(aspect: number = this.#viewportAspect()): void {
    const camera = this.getCamera();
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
    this.#applyPadding();
    camera.updateProjectionMatrix();
  }

  /**
   * Rewrite the projection's NDC mapping to inset the surface by `#padding`
   * (see {@link paddingViewOffset}). Must be called after the base projection
   * and before `#applyFit`/`updateProjectionMatrix`, since it derives from the
   * camera's current frustum.
   */
  #applyPadding(): void {
    const camera = this.getCamera();
    const view = paddingViewOffset(
      this.#viewportWidth,
      this.#viewportHeight,
      this.#padding,
    );
    if (view)
      camera.setViewOffset(
        view.fullWidth,
        view.fullHeight,
        view.offsetX,
        view.offsetY,
        view.width,
        view.height,
      );
    else camera.clearViewOffset();
  }

  /** Move the camera so the unit-sphere clip is as large as possible. */
  #applyFit(aspect: number = this.#viewportAspect()): void {
    const camera = this.getCamera();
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
    // Keep the interaction camera at the fitted distance so its folded dolly
    // always starts from the current baseline.
    this.#controlCamera.position.setLength(this.#fitDistance);
    // Near/far bracket the clip sphere (and the box corners, reach √3), so a
    // large fov-induced camera distance never falls past the far plane.
    const distance = camera.position.length();
    const reach = Math.sqrt(3) + 0.1;
    camera.near = Math.max(0.01, distance - reach);
    camera.far = distance + reach;
    camera.updateProjectionMatrix();
  }

  /** Create a camera of `type`; the orthographic frustum fits `aspect`. */
  #createCamera(
    type: CameraType,
    aspect: number,
    fov: number,
  ): PerspectiveCamera | OrthographicCamera {
    return type === CameraType.orthographic
      ? new OrthographicCamera(-aspect, aspect, 1, -1, 0.01, 100)
      : new PerspectiveCamera(fov, aspect, 0.01, 100);
  }

  #swapCamera(): void {
    const aspect = this.#viewportAspect();
    const camera = this.#createCamera(this.#cameraType, aspect, this.#fov);
    this.setCamera(camera);
    this.#resetRenderCameraPose();
    this.#controls.handleResize();
  }

  /** Pin the render camera to its canonical, never-rotated view pose. */
  #resetRenderCameraPose(): void {
    const camera = this.getCamera();
    camera.up.set(0, 1, 0);
    camera.position.set(0, 0, this.#fitDistance);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }

  #rebuild(analyzed: AnalyzedSurface): void {
    this.#analyzed = analyzed;
    const material = this.#buildMaterial(analyzed);
    this.#mesh.material = material;
    this.#currentMaterial?.dispose();
    this.#currentMaterial = material;
  }

  #buildMaterial(
    analyzed: AnalyzedSurface,
  ): ImplicitSurfaceNodeMaterial<ShadingBackend<SurfaceMaterialProperties>> {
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

    return new ImplicitSurfaceNodeMaterial({
      surfaces: [
        {
          ast: analyzed.ast,
          gradAst: analyzed.gradAst,
          defs: analyzed.defs,
          material: this.#material,
          enabled: uniform(true),
          degree: analyzed.degree,
          nodeType: NodeType.chebyshev,
        },
      ],
      params: paramNodes,
      zoom: this.#scaleU,
      tolerance: this.#toleranceU,
      maxIterations: MAX_ITERATIONS,
      cameraType: this.#cameraType,
      shading: this.#shading,
    });
  }
}
