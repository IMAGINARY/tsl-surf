import { BasicUI, ZOOM_MAX, ZOOM_MIN, cssToColor, colorToCss } from "./basic";
import type { SetEquationResult } from "./basic";
import {
  AAMode,
  ImageFormat,
  supportedImageFormats,
  toImageFormatOptions,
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
const equationInput = document.getElementById("equation") as HTMLInputElement;
const messageEl = document.getElementById("message")!;
const paramsEl = document.getElementById("params")!;

// Panel collapse/expand: close hides it and reveals the ✎ button.
const panelEl = document.getElementById("panel")!;
const panelClose = document.getElementById("panel-close") as HTMLButtonElement;
const panelOpen = document.getElementById("panel-open") as HTMLButtonElement;
panelClose.addEventListener("click", () => {
  panelEl.hidden = true;
  panelOpen.hidden = false;
});
panelOpen.addEventListener("click", () => {
  panelEl.hidden = false;
  panelOpen.hidden = true;
});

const ui = await BasicUI.createBasicUI();
app.appendChild(ui.domElement);
const renderer = ui.renderer;

/**
 * Rebuild the parameter sliders for `names` (on demand, per accepted
 * equation). Values are read from the renderer so they reflect the current
 * surface; each slider ranges over [0, 1].
 */
function syncParameterSliders(names: string[]): void {
  const values = renderer.getParameters();
  paramsEl.replaceChildren();
  for (const name of names) {
    const row = document.createElement("div");
    row.className = "row";

    const label = document.createElement("label");
    label.textContent = name;

    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = "1";
    input.step = "0.01";

    const value = values[name] ?? 0.5;
    input.value = String(Math.min(1, Math.max(0, value)));

    const val = document.createElement("span");
    val.className = "param-val";
    val.textContent = value.toFixed(2);

    input.addEventListener("input", () => {
      const next = Number(input.value);
      val.textContent = next.toFixed(2);
      renderer.setParameters({ [name]: next });
    });

    row.append(label, input, val);
    paramsEl.appendChild(row);
  }
}

function showResult(result: SetEquationResult): void {
  if (result.ok) {
    messageEl.classList.remove("error");
    messageEl.textContent = result.parameters.length
      ? `ok — parameters: ${result.parameters.join(", ")}`
      : "ok — no parameters";
    syncParameterSliders(result.parameters);
  } else {
    messageEl.classList.add("error");
    const position = result.pos ?? "?";
    messageEl.textContent = `[${result.code}] at position ${position}\n${result.message}`;
  }
}

function applyEquation(): void {
  showResult(renderer.setSurfaceEquation(equationInput.value));
}

equationInput.value = renderer.getSurfaceEquation();
equationInput.addEventListener("change", applyEquation);
equationInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") applyEquation();
});
applyEquation();

// --- material and background colors & opacities -------------------------------------------------------
const frontColorInput = document.getElementById(
  "front-color",
) as HTMLInputElement;
const backColorInput = document.getElementById(
  "back-color",
) as HTMLInputElement;
const opacityInput = document.getElementById("opacity") as HTMLInputElement;
const opacityVal = document.getElementById("opacity-val")!;

const bgColorInput = document.getElementById("bg-color") as HTMLInputElement;
const bgOpacityInput = document.getElementById(
  "bg-opacity",
) as HTMLInputElement;
const bgOpacityVal = document.getElementById("bg-opacity-val")!;

function syncColorInputs(): void {
  frontColorInput.value = colorToCss(renderer.getFrontColor());
  console.log(colorToCss(renderer.getFrontColor()));
  backColorInput.value = colorToCss(renderer.getBackColor());
  bgColorInput.value = colorToCss(renderer.getBackgroundColor());
  const opacity = renderer.getOpacity();
  opacityInput.value = String(opacity);
  opacityVal.textContent = opacity.toFixed(2);
  const bgOpacity = renderer.getBackgroundOpacity();
  bgOpacityInput.value = String(bgOpacity);
  bgOpacityVal.textContent = bgOpacity.toFixed(2);
}
syncColorInputs();

frontColorInput.addEventListener("input", () =>
  renderer.setFrontColor(cssToColor(frontColorInput.value)),
);
backColorInput.addEventListener("input", () =>
  renderer.setBackColor(cssToColor(backColorInput.value)),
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
});

// --- camera fov (0 = orthographic) -----------------------------------------
const fovInput = document.getElementById("fov") as HTMLInputElement;
const fovVal = document.getElementById("fov-val")!;

function syncFov(): void {
  const fov = renderer.getCameraFov();
  fovInput.value = String(fov);
  fovVal.textContent = fov === 0 ? "ortho" : `${fov}°`;
}
fovInput.addEventListener("input", () => {
  renderer.setCameraFov(Number(fovInput.value));
  syncFov();
});
syncFov();

// --- zoom (non-linear over [ZOOM_MIN, ZOOM_MAX]) ---------------------------
// The slider is normalized to [0, 1]; a geometric mapping gives even
// resolution across the renderer's ~3.4-decade clamp range.
const zoomInput = document.getElementById("zoom") as HTMLInputElement;
const zoomVal = document.getElementById("zoom-val")!;
const ZOOM_LOG_RANGE = Math.log(ZOOM_MAX / ZOOM_MIN);
function sliderToZoom(t: number): number {
  return ZOOM_MIN * Math.exp(t * ZOOM_LOG_RANGE);
}
function zoomToSlider(zoom: number): number {
  const t = Math.log(zoom / ZOOM_MIN) / ZOOM_LOG_RANGE;
  return Math.min(1, Math.max(0, t));
}
function syncZoom(): void {
  const zoom = renderer.getZoom();
  zoomInput.value = String(zoomToSlider(zoom));
  zoomVal.textContent = zoom.toFixed(2);
}
zoomInput.addEventListener("input", () => {
  renderer.setZoom(sliderToZoom(Number(zoomInput.value)));
});
// The renderer emits `zoom` on every change (slider, API, or mouse dolly).
renderer.on("zoom", syncZoom);
syncZoom();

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

/** PNG is lossless: the quality slider only applies to lossy formats. */
function syncCaptureFormat(): void {
  captureQualityInput.disabled = captureFormatSelect.value === ImageFormat.png;
  captureQualityVal.textContent = Number(captureQualityInput.value).toFixed(2);
}
captureQualityInput.addEventListener("input", syncCaptureFormat);
captureFormatSelect.addEventListener("change", syncCaptureFormat);
syncCaptureFormat();

captureButton.addEventListener("click", async () => {
  // Open synchronously so the user gesture is still active (popup blockers
  // reject window.open after an await).
  const win = window.open("", "_blank");
  captureButton.disabled = true;
  captureFormatSelect.disabled = true;
  captureQualityInput.disabled = true;
  try {
    const blob = await renderer.capture({
      width: 1024,
      height: 1024,
      antiAliasing: { mode: AAMode.ssaa, level: 4 },
      format: toImageFormatOptions(
        captureFormatSelect.value as ImageFormat,
        Number(captureQualityInput.value),
      ),
    });
    const url = URL.createObjectURL(blob);
    if (win) {
      win.location.href = url;
      win.addEventListener("load", () => URL.revokeObjectURL(url));
    } else {
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    document.documentElement.dataset.status = "captured";
  } catch (e) {
    win?.close();
    document.documentElement.dataset.status =
      "error: " + ((e as Error)?.message ?? String(e));
  } finally {
    captureButton.disabled = false;
    captureFormatSelect.disabled = false;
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
    ) => Promise<Blob>;
  }
}
window.basicUI = ui;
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

// Wait for the first on-demand render before declaring success.
await new Promise<void>((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
);
document.documentElement.dataset.status = "rendered";
