import { BasicUI } from "./basic";
import type { SetEquationResult } from "./basic";
import { AAMode, ImageFormat } from "./types";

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

// --- colors & opacity -------------------------------------------------------
const frontColorInput = document.getElementById(
  "front-color",
) as HTMLInputElement;
const backColorInput = document.getElementById(
  "back-color",
) as HTMLInputElement;
const opacityInput = document.getElementById("opacity") as HTMLInputElement;
const opacityVal = document.getElementById("opacity-val")!;

// The renderer works in linear space; <input type="color"> is sRGB.
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const linearToSrgb = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

function linearRgbToHex(r: number, g: number, b: number): string {
  const hex = (c: number): string =>
    Math.round(clamp01(linearToSrgb(c)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function hexToLinearRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = match ? parseInt(match[1], 16) : 0;
  return [
    srgbToLinear(((n >> 16) & 255) / 255),
    srgbToLinear(((n >> 8) & 255) / 255),
    srgbToLinear((n & 255) / 255),
  ];
}

function syncColorInputs(): void {
  const front = renderer.getFrontColor();
  const back = renderer.getBackColor();
  frontColorInput.value = linearRgbToHex(front[0], front[1], front[2]);
  backColorInput.value = linearRgbToHex(back[0], back[1], back[2]);
  opacityInput.value = String(front[3]);
  opacityVal.textContent = front[3].toFixed(2);
}
syncColorInputs();

frontColorInput.addEventListener("input", () => {
  const a = renderer.getFrontColor()[3];
  const [r, g, b] = hexToLinearRgb(frontColorInput.value);
  renderer.setFrontColor([r, g, b, a]);
});
backColorInput.addEventListener("input", () => {
  const a = renderer.getBackColor()[3];
  const [r, g, b] = hexToLinearRgb(backColorInput.value);
  renderer.setBackColor([r, g, b, a]);
});
opacityInput.addEventListener("input", () => {
  const a = Number(opacityInput.value);
  opacityVal.textContent = a.toFixed(2);
  const [fr, fg, fb] = renderer.getFrontColor();
  renderer.setFrontColor([fr, fg, fb, a]);
  const [br, bg, bb] = renderer.getBackColor();
  renderer.setBackColor([br, bg, bb, a]);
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

// --- background -------------------------------------------------------------
const bgColorInput = document.getElementById("bg-color") as HTMLInputElement;
const bgOpacityInput = document.getElementById(
  "bg-opacity",
) as HTMLInputElement;
const bgOpacityVal = document.getElementById("bg-opacity-val")!;

function syncBackground(): void {
  const [r, g, b, a] = renderer.getBackground();
  bgColorInput.value = linearRgbToHex(r, g, b);
  bgOpacityInput.value = String(a);
  bgOpacityVal.textContent = a.toFixed(2);
}
bgColorInput.addEventListener("input", () => {
  const a = renderer.getBackground()[3];
  const [r, g, b] = hexToLinearRgb(bgColorInput.value);
  renderer.setBackground([r, g, b, a]);
});
bgOpacityInput.addEventListener("input", () => {
  const a = Number(bgOpacityInput.value);
  const [r, g, b] = renderer.getBackground();
  renderer.setBackground([r, g, b, a]);
  bgOpacityVal.textContent = a.toFixed(2);
});
syncBackground();

// --- capture ----------------------------------------------------------------
const captureButton = document.getElementById("capture") as HTMLButtonElement;

captureButton.addEventListener("click", async () => {
  // Open synchronously so the user gesture is still active (popup blockers
  // reject window.open after an await).
  const win = window.open("", "_blank");
  captureButton.disabled = true;
  try {
    const blob = await renderer.capture({
      width: 1024,
      height: 1024,
      antiAliasing: { mode: AAMode.ssaa, level: 4 },
      format: { type: ImageFormat.png },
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
    format: { type: format, quality: 0.92 },
  });

// Wait for the first on-demand render before declaring success.
await new Promise<void>((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
);
document.documentElement.dataset.status = "rendered";
