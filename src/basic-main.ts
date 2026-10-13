/// <reference types="vite/client" />
import {
  BasicUI,
  SCALE_MAX,
  SCALE_MIN,
  cssToColor,
  colorToCss,
  jsurfToState,
} from "./basic";
import type {
  BasicRendererStateV1,
  EquationValidationResult,
  JsurfStateResult,
  SetEquationResult,
  ShaderCode,
  StateImportResult,
  ValidatedSurfaceEquation,
} from "./basic";
import {
  clearState,
  loadState,
  saveState,
  type PersistedBasic,
  type PersistedUi,
} from "./basic/dev-persist";
import {
  AAMode,
  ImageFormat,
  RendererType,
  supportedImageFormats,
  toImageFormatOptions,
  captureFailureMessage,
  type CaptureResult,
} from "./types";

// Bootstrap errors surface for headless verification / debugging, mirroring
// the app's `main.ts` hook.
window.addEventListener("error", (e) => {
  document.documentElement.dataset.status = "error: " + e.message;
});
window.addEventListener("unhandledrejection", (e) => {
  document.documentElement.dataset.status =
    "error: " + ((e.reason as Error)?.message ?? String(e.reason));
});

const app = document.getElementById("app")!;
const equationInput = document.getElementById(
  "equation",
) as HTMLTextAreaElement;
const equationHighlight = document.querySelector<HTMLDivElement>(
  ".equation-highlight",
)!;
const equationEditor = equationInput.closest(".equation-editor")!;
const equationErrorPopup = document.getElementById("equation-error")!;
const paramsEl = document.getElementById("params")!;

// Panel sidebar: close hides it (renderer reflows to fill) and reveals the ✎
// button; the sidebar is user-resizable via its inner edge handle.
const MIN_PANEL_WIDTH = 390;
const MIN_RENDERER_WIDTH = 120;
const PANEL_MAX_WIDTH = 1600;

const panelEl = document.getElementById("panel")!;
const panelClose = document.getElementById("panel-close") as HTMLButtonElement;
const panelOpen = document.getElementById("panel-open") as HTMLButtonElement;
const panelResize = document.getElementById("panel-resize")!;

/** Widest the sidebar may grow, always leaving the renderer a sliver. */
function maxPanelWidth(): number {
  return Math.max(
    MIN_PANEL_WIDTH,
    Math.min(window.innerWidth - MIN_RENDERER_WIDTH, PANEL_MAX_WIDTH),
  );
}

/** Clamp and apply a sidebar width in CSS pixels. */
function setPanelWidth(width: number): void {
  const max = maxPanelWidth();
  const clamped = Math.min(max, Math.max(MIN_PANEL_WIDTH, width));
  // The sidebar width is a CSS variable so the floating close button (fixed
  // just outside the panel) tracks it.
  document.documentElement.style.setProperty(
    "--panel-width",
    `${Math.round(clamped)}px`,
  );
}

/** Show/hide the sidebar (keeps the close/open buttons in sync). */
function applyPanelHidden(hidden: boolean): void {
  panelEl.hidden = hidden;
  panelClose.hidden = hidden;
  panelOpen.hidden = !hidden;
  panelOpen.setAttribute("aria-expanded", String(!hidden));
}

panelClose.addEventListener("click", () => applyPanelHidden(true));
panelOpen.addEventListener("click", () => applyPanelHidden(false));

panelResize.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  panelResize.setPointerCapture(e.pointerId);
  document.body.classList.add("panel-resizing");
});
panelResize.addEventListener("pointermove", (e) => {
  if (!panelResize.hasPointerCapture(e.pointerId)) return;
  setPanelWidth(e.clientX - panelEl.getBoundingClientRect().left);
});
function endPanelResize(e: PointerEvent): void {
  if (panelResize.hasPointerCapture(e.pointerId))
    panelResize.releasePointerCapture(e.pointerId);
  document.body.classList.remove("panel-resizing");
}
panelResize.addEventListener("pointerup", endPanelResize);
panelResize.addEventListener("pointercancel", endPanelResize);

// Re-clamp after a viewport change so the sidebar never overruns the edge.
window.addEventListener("resize", () => {
  setPanelWidth(panelEl.getBoundingClientRect().width);
});

// Fullscreen toggle: puts the whole document element in fullscreen.
const fullscreenButton = document.getElementById(
  "panel-fullscreen",
) as HTMLButtonElement;

function syncFullscreenButton(): void {
  const active = document.fullscreenElement === document.documentElement;
  fullscreenButton.textContent = active ? "⤡" : "⛶";
  fullscreenButton.title = active ? "exit fullscreen" : "fullscreen";
  fullscreenButton.setAttribute("aria-pressed", String(active));
  document.documentElement.dataset.fullscreen = String(active);
}

fullscreenButton.addEventListener("click", () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
});
document.addEventListener("fullscreenchange", syncFullscreenButton);
syncFullscreenButton();

const FORCE_WEBGL_PARAM = "forceWebGL";

/** Backend mode seeded from the URL (`?forceWebGL` present and truthy). */
function readForcedWebGL(): boolean {
  const value = new URLSearchParams(location.search).get(FORCE_WEBGL_PARAM);
  return value !== null && value !== "0" && value !== "false";
}

/** Mirror the selected backend into the URL so a reload restores it. */
function writeForcedWebGL(forceWebGL: boolean): void {
  const url = new URL(location.href);
  if (forceWebGL) url.searchParams.set(FORCE_WEBGL_PARAM, "1");
  else url.searchParams.delete(FORCE_WEBGL_PARAM);
  history.replaceState(null, "", url);
}

let ui = await BasicUI.createBasicUI({ forceWebGL: readForcedWebGL() });
app.appendChild(ui.domElement);
let renderer = ui.renderer;

// Dev-only: restore the renderer + sidebar state captured just before the last
// Vite full reload. `loadState` consumes the snapshot, so a Vite reload
// preserves state while a manual reload (Cmd+Shift+R) or a fresh tab starts
// clean. `?reset` clears it and boots defaults.
let savedPersist: PersistedBasic | null = null;
if (import.meta.env.DEV) {
  const params = new URLSearchParams(location.search);
  if (params.has("reset")) {
    clearState(sessionStorage);
    params.delete("reset");
    const query = params.toString();
    history.replaceState(null, "", query ? `?${query}` : location.pathname);
  }
  savedPersist = loadState(sessionStorage);
  if (savedPersist) {
    const result = renderer.import(JSON.stringify(savedPersist.renderer));
    if (!result.ok)
      console.warn("basic: ignored invalid persisted state:", result.message);
    if (savedPersist.ui?.panelWidth !== undefined)
      setPanelWidth(savedPersist.ui.panelWidth);
    if (savedPersist.ui?.panelHidden) applyPanelHidden(true);
  }
}

// Backend switcher. WebGPURenderer's `forceWebGL` is construction-time, so a
// switch snapshots the current state, disposes this UI, and boots a fresh
// BasicUI (new renderer) with the state restored.
const rendererModeSelect = document.getElementById(
  "renderer-mode",
) as HTMLSelectElement;
const rendererBackendEl = document.getElementById("renderer-backend")!;
rendererModeSelect.value = readForcedWebGL() ? "webgl" : "webgpu";

/**
 * Show which backend is actually running: the selected mode combined with the
 * renderer's resolved type. A WebGPU selection that resolved to WebGL2 is the
 * automatic fallback; an explicit WebGL2 selection is just WebGL2.
 */
function syncRendererBackend(): void {
  rendererBackendEl.textContent =
    rendererModeSelect.value === "webgl"
      ? "WebGL2"
      : renderer.getRendererType() === RendererType.webgl2
        ? "WebGL2 (fallback)"
        : "WebGPU";
}
syncRendererBackend();

let switchingRenderer = false;

async function switchRendererMode(forceWebGL: boolean): Promise<void> {
  if (switchingRenderer) return;
  switchingRenderer = true;
  rendererModeSelect.disabled = true;
  const state = renderer.getState();
  ui.dispose();
  ui.domElement.remove();
  ui = await BasicUI.createBasicUI({ forceWebGL });
  renderer = ui.renderer;
  app.appendChild(ui.domElement);
  renderer.setState(state);
  // Renderer-event subscriptions live on the renderer instance; re-attach.
  renderer.on("scale", syncScale);
  renderer.on("afterRender", syncExportText);
  window.basicUI = ui;
  syncFromRenderer();
  syncRendererBackend();
  writeForcedWebGL(forceWebGL);
  document.documentElement.dataset.status = "rendered";
  rendererModeSelect.disabled = false;
  switchingRenderer = false;
}

rendererModeSelect.addEventListener("change", () => {
  void switchRendererMode(rendererModeSelect.value === "webgl");
});

/**
 * Rebuild the parameter sliders for `names` (on demand, per accepted
 * equation). Values are read from the renderer so they reflect the current
 * surface; each slider ranges over [-1, 1].
 */
function syncParameterSliders(names: string[]): void {
  const values = renderer.getParameters();
  paramsEl.replaceChildren();
  paramsEl.hidden = names.length === 0;
  for (const name of names) {
    const field = document.createElement("div");
    field.className = "field";

    const head = document.createElement("span");
    head.className = "field-head";

    const label = document.createElement("span");
    label.textContent = name;

    const value = values[name] ?? 0.5;

    const val = document.createElement("span");
    val.className = "field-value";
    val.textContent = value.toFixed(3);

    const input = document.createElement("input");
    input.type = "range";
    input.min = "-1";
    input.max = "1";
    input.step = "0.001";
    input.value = String(Math.min(1, Math.max(-1, value)));

    input.addEventListener("input", () => {
      const next = Number(input.value);
      val.textContent = next.toFixed(3);
      renderer.setParameters({ [name]: next });
    });

    head.append(label, val);
    field.append(head, input);
    paramsEl.appendChild(field);
  }
}

/**
 * Source range of the current parse error, in raw-input offsets, or null when
 * the expression parses. Drives the red highlight behind the textarea.
 */
let errorRange: { start: number; end: number } | null = null;
/** Full formatted error text of the last failed apply, or null when valid. */
let lastErrorMessage: string | null = null;

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;",
  );
}

/** Escape a value for use inside a double-quoted HTML attribute. */
function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

/** Offset the backdrop scroll to match the textarea (shared scroll position). */
function syncHighlightScroll(): void {
  equationHighlight.scrollTop = equationInput.scrollTop;
  equationHighlight.scrollLeft = equationInput.scrollLeft;
}

/**
 * Mirror the textarea value into the backdrop, wrapping `errorRange` in a red
 * span. The backdrop has identical font/padding/wrapping to the textarea and
 * transparent text, so only the mark shows through.
 */
function renderHighlight(): void {
  const value = equationInput.value;
  let html: string;
  if (errorRange && value.length > 0) {
    // Clamp to the last character: an EOF error has pos === value.length and
    // should still mark something rather than nothing.
    const start = Math.min(Math.max(0, errorRange.start), value.length - 1);
    const end = Math.min(value.length, Math.max(start + 1, errorRange.end));
    html =
      escapeHtml(value.slice(0, start)) +
      `<span class="error-span" title="${escapeAttr(lastErrorMessage ?? "")}">${escapeHtml(value.slice(start, end))}</span>` +
      escapeHtml(value.slice(end));
  } else {
    html = escapeHtml(value);
  }
  // A trailing newline is dropped when rendered from a text node; append a
  // sentinel so the backdrop's last line matches the textarea's.
  equationHighlight.innerHTML = html + "\n";
  syncHighlightScroll();
}

function setStatus(ok: boolean, message: string | null): void {
  // The error span sits in the pointer-events:none backdrop behind the
  // textarea, so its `title` is unreachable; mirror the message onto the
  // textarea to make the hover tooltip work.
  equationInput.title = ok ? "" : (message ?? "");
  equationErrorPopup.textContent = ok ? "" : (message ?? "");
  equationEditor.classList.toggle("invalid", !ok);
  lastErrorMessage = ok ? null : message;
}

function showResult(result: SetEquationResult): void {
  if (result.ok) {
    errorRange = null;
    setStatus(true, null);
    syncParameterSliders(result.parameters);
  } else {
    errorRange =
      result.pos === undefined
        ? null
        : { start: result.pos, end: result.end ?? result.pos + 1 };
    setStatus(false, result.message);
  }
  renderHighlight();
}

/**
 * Apply the cheap validation result: caret + status only. Never rebuilds the
 * shader and never touches the parameter sliders.
 */
function showValidation(result: EquationValidationResult): void {
  if (result.ok) {
    errorRange = null;
    setStatus(true, null);
  } else {
    errorRange =
      result.pos === undefined
        ? null
        : { start: result.pos, end: result.end ?? result.pos + 1 };
    setStatus(false, result.message);
  }
  renderHighlight();
}

/** Last source that passed validation, or null while the input is invalid. */
let pendingEquation: ValidatedSurfaceEquation | null = null;
/** Source of the last build, to avoid a redundant rebuild on blur. */
let committedSource: string | null = null;
/** True once `input` has run: distinguishes "invalid" from "never validated". */
let hasValidated = false;

/**
 * Build+compile from the last validated equation. Builds only when the source
 * is valid and differs from the last build; an invalid source leaves the
 * rendered surface untouched.
 */
function commitValidated(): void {
  if (!pendingEquation || pendingEquation.equation === committedSource) return;
  const params = renderer.setValidatedSurfaceEquation(pendingEquation);
  committedSource = pendingEquation.equation;
  errorRange = null;
  setStatus(true, null);
  renderHighlight();
  syncParameterSliders(params);
}

function applyEquation(): void {
  // Sources that never went through live validation (initial load, or a
  // programmatic set) take the parse-and-build wrapper.
  if (!hasValidated) {
    showResult(renderer.setSurfaceEquation(equationInput.value));
    return;
  }
  commitValidated();
}

let applyTimer: number | undefined;
/** Build ~250ms after the last valid keystroke (parsing runs every keystroke). */
function scheduleApply(): void {
  if (applyTimer !== undefined) clearTimeout(applyTimer);
  applyTimer = window.setTimeout(commitValidated, 250);
}

equationInput.value = renderer.getSurfaceEquation();
equationInput.addEventListener("input", () => {
  hasValidated = true;
  const result = renderer.validateSurfaceEquation(equationInput.value);
  pendingEquation = result.ok ? result.equation : null;
  showValidation(result);
  if (result.ok) scheduleApply();
  else if (applyTimer !== undefined) clearTimeout(applyTimer);
});
equationInput.addEventListener("scroll", syncHighlightScroll);
equationInput.addEventListener("change", () => {
  if (applyTimer !== undefined) clearTimeout(applyTimer);
  applyEquation();
});
equationInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    if (applyTimer !== undefined) clearTimeout(applyTimer);
    applyEquation();
  }
});
applyEquation();

// --- material and background colors & opacities -------------------------------------------------------
const positiveColorInput = document.getElementById(
  "positive-color",
) as HTMLInputElement;
const negativeColorInput = document.getElementById(
  "negative-color",
) as HTMLInputElement;
const opacityInput = document.getElementById("opacity") as HTMLInputElement;
const opacityVal = document.getElementById("opacity-val")!;

const bgColorInput = document.getElementById("bg-color") as HTMLInputElement;
const bgOpacityInput = document.getElementById(
  "bg-opacity",
) as HTMLInputElement;
const bgOpacityVal = document.getElementById("bg-opacity-val")!;

/** A fully transparent background makes its colour chooser irrelevant. */
function syncBackgroundColorEnabled(): void {
  bgColorInput.disabled = Number(bgOpacityInput.value) === 0;
}

function syncColorInputs(): void {
  positiveColorInput.value = colorToCss(renderer.getPositiveColor());
  negativeColorInput.value = colorToCss(renderer.getNegativeColor());
  bgColorInput.value = colorToCss(renderer.getBackgroundColor());
  const opacity = renderer.getOpacity();
  opacityInput.value = String(opacity);
  opacityVal.textContent = opacity.toFixed(2);
  const bgOpacity = renderer.getBackgroundOpacity();
  if (bgOpacity !== 0 && bgOpacity !== 1)
    bgOpacityInput.step = bgOpacityInput.dataset.fineStep!;
  bgOpacityInput.value = String(bgOpacity);
  bgOpacityVal.textContent = bgOpacity.toFixed(2);
  syncBackgroundColorEnabled();
}
syncColorInputs();

positiveColorInput.addEventListener("input", () =>
  renderer.setPositiveColor(cssToColor(positiveColorInput.value)),
);
negativeColorInput.addEventListener("input", () =>
  renderer.setNegativeColor(cssToColor(negativeColorInput.value)),
);
opacityInput.addEventListener("input", () => {
  const opacity = Number(opacityInput.value);
  opacityVal.textContent = opacity.toFixed(2);
  renderer.setOpacity(opacity);
});

bgColorInput.addEventListener("input", () => {
  renderer.setBackgroundColor(cssToColor(bgColorInput.value));
});
bgOpacityInput.addEventListener("input", () => {
  const opacity = Number(bgOpacityInput.value);
  bgOpacityVal.textContent = opacity.toFixed(2);
  renderer.setBackgroundOpacity(opacity);
  syncBackgroundColorEnabled();
});

// --- camera fov (0 = orthographic) -----------------------------------------
const fovInput = document.getElementById("fov") as HTMLInputElement;
const fovVal = document.getElementById("fov-val")!;

function syncFov(): void {
  const fov = renderer.getCameraFov();
  fovInput.value = String(fov);
  fovVal.textContent = `${fov === 0 ? "(orthographic) " : ""}${fov}°`;
}
fovInput.addEventListener("input", () => {
  renderer.setCameraFov(Number(fovInput.value));
  syncFov();
});
syncFov();

// --- scale (non-linear over [SCALE_MIN, SCALE_MAX]) ---------------------------
// The slider is normalized to [0, 1]; a geometric mapping gives even
// resolution across the renderer's ~3.4-decade clamp range.
const scaleInput = document.getElementById("scale") as HTMLInputElement;
const scaleVal = document.getElementById("scale-val")!;
const SCALE_LOG_RANGE = Math.log(SCALE_MAX / SCALE_MIN);
function sliderToScale(t: number): number {
  return SCALE_MIN * Math.exp(t * SCALE_LOG_RANGE);
}
function scaleToSlider(scale: number): number {
  const t = Math.log(scale / SCALE_MIN) / SCALE_LOG_RANGE;
  return Math.min(1, Math.max(0, t));
}
function syncScale(): void {
  const scale = renderer.getScale();
  scaleInput.value = String(scaleToSlider(scale));
  scaleVal.textContent = scale.toFixed(3);
}
scaleInput.addEventListener("input", () => {
  renderer.setScale(sliderToScale(Number(scaleInput.value)));
});
// The renderer emits `scale` on every change (slider, API, or mouse dolly).
renderer.on("scale", syncScale);
syncScale();

// --- background -------------------------------------------------------------

// --- capture ----------------------------------------------------------------
const captureButton = document.getElementById("capture") as HTMLButtonElement;
const captureFormatSelect = document.getElementById(
  "capture-format",
) as HTMLSelectElement;

// Populate once from the formats this browser can encode (PNG first/default).
const FORMAT_LABELS: Record<ImageFormat, string> = {
  [ImageFormat.png]: "PNG",
  [ImageFormat.webp]: "WebP",
  [ImageFormat.jpeg]: "JPEG",
  [ImageFormat.avif]: "AVIF",
};
for (const type of supportedImageFormats()) {
  const option = document.createElement("option");
  option.value = type;
  option.textContent = FORMAT_LABELS[type];
  captureFormatSelect.appendChild(option);
}

const captureQualityInput = document.getElementById(
  "capture-quality",
) as HTMLInputElement;
const captureQualityVal = document.getElementById("capture-quality-val")!;
const captureSizeInput = document.getElementById(
  "capture-size",
) as HTMLInputElement;

/** PNG is lossless: the quality slider only applies to lossy formats. */
function syncCaptureFormat(): void {
  captureQualityInput.disabled = captureFormatSelect.value === ImageFormat.png;
  captureQualityVal.textContent = Number(captureQualityInput.value).toFixed(2);
}
captureQualityInput.addEventListener("input", syncCaptureFormat);
captureFormatSelect.addEventListener("change", syncCaptureFormat);
syncCaptureFormat();

// Restore dev-only capture preferences (the renderer state is restored at boot;
// capture settings are UI chrome, applied here once the inputs exist).
if (savedPersist?.ui) {
  const { captureFormat, captureQuality, captureSize } = savedPersist.ui;
  if (
    captureFormat !== undefined &&
    Array.from(captureFormatSelect.options).some(
      (o) => o.value === captureFormat,
    )
  )
    captureFormatSelect.value = captureFormat;
  if (captureQuality !== undefined)
    captureQualityInput.value = String(captureQuality);
  if (captureSize !== undefined) captureSizeInput.value = String(captureSize);
  syncCaptureFormat();
}

/** UI chrome captured alongside the renderer state for dev persistence. */
function snapshotUi(): PersistedUi {
  const panelWidth = parseFloat(
    document.documentElement.style.getPropertyValue("--panel-width"),
  );
  return {
    panelWidth: Number.isFinite(panelWidth) ? panelWidth : undefined,
    panelHidden: panelEl.hidden !== false,
    captureFormat: captureFormatSelect.value,
    captureQuality: Number(captureQualityInput.value),
    captureSize: Number(captureSizeInput.value),
  };
}

// Dev-only: persist state right before a Vite full reload (any edit to a module
// in this page's graph). A manual reload fires no such event, so it starts
// clean; the snapshot is consumed once on the next boot.
if (import.meta.hot) {
  import.meta.hot.on("vite:beforeFullReload", () => {
    saveState(sessionStorage, {
      renderer: JSON.parse(renderer.export()) as BasicRendererStateV1,
      ui: snapshotUi(),
    });
  });
}

captureButton.addEventListener("click", async () => {
  // Open synchronously so the user gesture is still active (popup blockers
  // reject window.open after an await).
  const win = window.open("", "_blank");
  captureButton.disabled = true;
  captureFormatSelect.disabled = true;
  captureQualityInput.disabled = true;
  captureSizeInput.disabled = true;
  // Dim the rendered surface while the capture is in flight.
  app.style.filter = "saturate(0.5)";
  try {
    const size = Number(captureSizeInput.value);
    const result = await renderer.capture({
      width: size,
      height: size,
      antiAliasing: { mode: AAMode.ssaa, level: 4 },
      format: toImageFormatOptions(
        captureFormatSelect.value as ImageFormat,
        Number(captureQualityInput.value),
      ),
    });
    if (!result.ok) {
      win?.close();
      console.error("capture failed:", result.error.error);
      const message = captureFailureMessage(result.error);
      document.documentElement.dataset.status = "error: " + message;
      alert(`Image capture failed: ${message} (see console for details).`);
      return;
    }
    const url = URL.createObjectURL(result.image);
    if (win) {
      win.location.href = url;
      win.addEventListener("load", () => URL.revokeObjectURL(url));
    } else {
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    document.documentElement.dataset.status = "captured";
  } catch (e) {
    win?.close();
    const message = (e as Error)?.message ?? String(e);
    document.documentElement.dataset.status = "error: " + message;
    alert(`Image capture failed: ${message}`);
  } finally {
    app.style.filter = "";
    captureButton.disabled = false;
    captureFormatSelect.disabled = false;
    captureSizeInput.disabled = false;
    syncCaptureFormat();
  }
});

// Expose for interactive/automated inspection.
declare global {
  interface Window {
    basicUI?: BasicUI;
    captureBasic?: (
      size?: number,
      mode?: AAMode,
      format?: ImageFormat,
    ) => Promise<CaptureResult>;
    exportBasic?: () => string;
    importBasic?: (text: string) => StateImportResult;
    importBasicJsurf?: (text: string) => JsurfStateResult;
    shaderBasic?: () => Promise<ShaderCode>;
  }
}
window.basicUI = ui;
window.exportBasic = () => renderer.export();
window.importBasic = (text) => renderer.import(text);
window.importBasicJsurf = (text) => jsurfToState(text);
window.shaderBasic = () => renderer.getShaderCode();
window.captureBasic = (
  size = 512,
  mode = AAMode.ssaa,
  format = ImageFormat.png,
) =>
  renderer.capture({
    width: size,
    height: size,
    antiAliasing: { mode, level: 4 },
    format: toImageFormatOptions(format),
  });

// --- state export / import --------------------------------------------------
const stateExportButton = document.getElementById(
  "state-export",
) as HTMLButtonElement;
const stateImportButton = document.getElementById(
  "state-import",
) as HTMLButtonElement;
const stateFileInput = document.getElementById(
  "state-file",
) as HTMLInputElement;
const importText = document.getElementById(
  "state-import-text",
) as HTMLTextAreaElement;
const exportText = document.getElementById(
  "state-export-text",
) as HTMLTextAreaElement;
const stateParseButton = document.getElementById(
  "state-parse",
) as HTMLButtonElement;

/**
 * Pull every control back into sync with the renderer, used after an import
 * replaces the whole state. Mirrors the initial-load sync below.
 */
function syncFromRenderer(): void {
  equationInput.value = renderer.getSurfaceEquation();
  committedSource = equationInput.value;
  pendingEquation = null;
  hasValidated = false;
  errorRange = null;
  setStatus(true, null);
  renderHighlight();
  syncParameterSliders(Object.keys(renderer.getParameters()));
  syncColorInputs();
  syncFov();
  syncScale();
}

stateExportButton.addEventListener("click", () => {
  const blob = new Blob([renderer.export()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "tsl-surf.json";
  anchor.click();
  URL.revokeObjectURL(url);
});

stateImportButton.addEventListener("click", () => stateFileInput.click());

stateFileInput.addEventListener("change", async () => {
  const file = stateFileInput.files?.[0];
  stateFileInput.value = "";
  if (!file) return;
  const result = renderer.import(await file.text());
  if (result.ok) {
    syncFromRenderer();
    document.documentElement.dataset.status = "imported";
  } else {
    document.documentElement.dataset.status = "error: " + result.message;
    alert(result.message);
  }
});

/**
 * Refresh the export editor with the current state. Re-runs after every real
 * render, so any state change (slider, equation, camera, import) is reflected.
 */
function syncExportText(): void {
  exportText.readOnly = true;
  exportText.value = JSON.stringify(JSON.parse(renderer.export()), null, 2);
}
syncExportText();
renderer.on("afterRender", syncExportText);

stateParseButton.addEventListener("click", () => {
  const result = renderer.import(importText.value);
  if (result.ok) {
    syncFromRenderer();
    document.documentElement.dataset.status = "imported";
  } else {
    document.documentElement.dataset.status = "error: " + result.message;
    alert(result.message);
  }
});

// --- jsurf import -----------------------------------------------------------
const jsurfFileButton = document.getElementById(
  "jsurf-import-file",
) as HTMLButtonElement;
const jsurfUrlButton = document.getElementById(
  "jsurf-import-url",
) as HTMLButtonElement;
const jsurfFileInput = document.getElementById(
  "jsurf-file",
) as HTMLInputElement;
const jsurfUrlInput = document.getElementById("jsurf-url") as HTMLInputElement;

/**
 * Convert and apply a `.jsurf` document. Conversion failures block the import;
 * warnings (features the renderer approximates) still import and are surfaced.
 */
function importJsurf(text: string): void {
  const result = jsurfToState(text);
  if (!result.ok) {
    document.documentElement.dataset.status = "error: " + result.message;
    alert(`jsurf import failed:\n\n${result.message}`);
    return;
  }
  renderer.setState(result.state);
  syncFromRenderer();
  if (result.warnings.length > 0) {
    console.warn("jsurf import warnings:", result.warnings);
    const list = result.warnings
      .map((w) => `- ${w.where}: ${w.message}`)
      .join("\n");
    document.documentElement.dataset.status = "imported-with-warnings";
    alert(`jsurf imported with warnings:\n\n${list}`);
  } else {
    document.documentElement.dataset.status = "imported";
  }
}

jsurfFileButton.addEventListener("click", () => jsurfFileInput.click());

jsurfFileInput.addEventListener("change", async () => {
  const file = jsurfFileInput.files?.[0];
  jsurfFileInput.value = "";
  if (!file) return;
  importJsurf(await file.text());
});

jsurfUrlButton.addEventListener("click", async () => {
  const url = jsurfUrlInput.value.trim();
  if (url === "") {
    alert("Enter a .jsurf URL first.");
    return;
  }
  jsurfUrlButton.disabled = true;
  try {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    importJsurf(await response.text());
  } catch (e) {
    const message = (e as Error)?.message ?? String(e);
    document.documentElement.dataset.status = "error: " + message;
    alert(`Could not fetch ${url}:\n\n${message}`);
  } finally {
    jsurfUrlButton.disabled = false;
  }
});

// Wait for the first on-demand render before declaring success.
await new Promise<void>((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
);
document.documentElement.dataset.status = "rendered";
