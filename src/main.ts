import { uniform, float } from "three/tsl";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";

import { parseExpression, ParseError, ErrorCode } from "./expression/parser";
import { collectParams } from "./expression/ast";
import { polyDegree } from "./expression/degree";
import { gradient } from "./expression/differentiate";
import {
  buildInterpolation,
  quadraticClipMatrix,
  type NodeType,
} from "./algorithm/interpolation";
import { buildSurfaceColorNode } from "./surface-node";
import { MaterialParams } from "./shading/material-params";
import { createScreenRenderer } from "./renderer";
import { ParameterPanel } from "./ui";
import type { TSLNode } from "./expression/compile-tsl";

// Surface bootstrap errors for headless verification / debugging.
window.addEventListener("error", (e) => {
  document.documentElement.dataset.status = "error: " + e.message;
});
window.addEventListener("unhandledrejection", (e) => {
  document.documentElement.dataset.status =
    "error: " + (e.reason?.message ?? String(e.reason));
});

// --- DOM ---
const view = document.getElementById("view")!;
const exprInput = document.getElementById("expr") as HTMLInputElement;
const errorEl = document.getElementById("error")!;
const paramsEl = document.getElementById("params")!;
const zoomInput = document.getElementById("zoom") as HTMLInputElement;
const alphaInput = document.getElementById("alpha") as HTMLInputElement;
const colorInput = document.getElementById("color") as HTMLInputElement;
const metalInput = document.getElementById("metalness") as HTMLInputElement;
const roughInput = document.getElementById("roughness") as HTMLInputElement;
const twoSidedInput = document.getElementById("twosided") as HTMLInputElement;
const proxyInput = document.getElementById("show-proxy") as HTMLInputElement;
const clipInput = document.getElementById("show-clip") as HTMLInputElement;
const lightInputs = [0, 1, 2].map(
  (i) => document.getElementById(`show-light-${i}`) as HTMLInputElement,
);
const nodesSelect = document.getElementById("nodes") as HTMLSelectElement;
const approxDegInput = document.getElementById(
  "approx-degree",
) as HTMLInputElement;
const approxNote = document.getElementById("approx-note")!;

const zoomVal = document.getElementById("zoom-val")!;
const alphaVal = document.getElementById("alpha-val")!;
const metalVal = document.getElementById("metalness-val")!;
const roughVal = document.getElementById("roughness-val")!;

// --- persistent uniforms / state (shared across rebuilds) ---
const zoomU = uniform(Number(zoomInput.value));
const material = new MaterialParams();
const paramUniforms = new Map<string, UniformNode<"float", number>>();
const B3 = quadraticClipMatrix();

let nodeType: NodeType = nodesSelect.value as NodeType;
let approxDegree = Number(approxDegInput.value);
let currentMaterial: MeshBasicNodeMaterial | null = null;

const panel = new ParameterPanel(paramsEl, (name, value) => {
  const u = paramUniforms.get(name);
  if (u) u.value = value;
});

function showError(err: unknown): void {
  if (!err) {
    errorEl.textContent = "";
    return;
  }
  // Parse/tokenize errors carry a machine-readable code; prefix it so the UI
  // shows the error type alongside the caret-annotated message.
  errorEl.textContent =
    err instanceof ParseError
      ? `[${err.code}] ${err.message}`
      : err instanceof Error
        ? err.message
        : String(err);
}

/** Rebuild the surface material from the current expression (structural change). */
function rebuild(): void {
  const src = exprInput.value;
  try {
    const expr = parseExpression(src);
    if (expr.type === "constant")
      throw new ParseError(
        "Expression must contain x, y or z (degree ≥ 1).",
        ErrorCode.NotASurface,
      );
    const ast = expr.node;
    // General (non-polynomial) expressions are approximated by a fixed-degree
    // polynomial interpolant along each ray; N is the configurable fallback.
    const N = polyDegree(ast) ?? approxDegree;
    approxNote.style.display = expr.type === "general" ? "" : "none";

    const paramNames = [...collectParams(ast)].sort();
    panel.sync(paramNames);

    // reconcile parameter uniforms with the panel values
    const values = panel.getValues();
    const paramNodes: Record<string, TSLNode> = {};
    for (const name of paramNames) {
      let u = paramUniforms.get(name);
      if (!u) {
        u = uniform(values.get(name)!);
        paramUniforms.set(name, u);
      } else {
        u.value = values.get(name)!;
      }
      paramNodes[name] = u;
    }
    for (const key of [...paramUniforms.keys()])
      if (!paramNames.includes(key)) paramUniforms.delete(key);

    const gradAst = gradient(ast);
    const interp = buildInterpolation(nodeType, N);

    const surf = buildSurfaceColorNode({
      ast,
      gradAst,
      params: paramNodes,
      zoom: zoomU,
      material,
      degree: interp.degree,
      nodes: interp.nodes,
      B: interp.B,
      B3,
    });

    const mat = new MeshBasicNodeMaterial();
    mat.colorNode = surf.rgb;
    mat.opacityNode = surf.a;
    mat.transparent = true;
    // write hit depth (surface-node assigns the built-in depth output) so
    // wireframe overlays and future scene objects occlude correctly
    mat.depthWrite = true;

    screen.setMaterial(mat);
    if (currentMaterial) currentMaterial.dispose();
    currentMaterial = mat;
    showError(null);
  } catch (e) {
    showError(e);
  }
}

// --- bootstrap ---
const placeholder = new MeshBasicNodeMaterial();
placeholder.colorNode = float(0);
const screen = await createScreenRenderer(view, placeholder);
const controls = new TrackballControls(screen.camera, view);
controls.target.set(0, 0, 0);

// --- control wiring ---
exprInput.addEventListener("change", rebuild);
nodesSelect.addEventListener("change", () => {
  nodeType = nodesSelect.value as NodeType;
  rebuild();
});
approxDegInput.addEventListener("change", () => {
  const v = Math.round(Number(approxDegInput.value));
  const clamped = Math.min(16, Math.max(2, v));
  approxDegInput.value = String(clamped);
  if (clamped !== approxDegree) {
    approxDegree = clamped;
    rebuild();
  }
});

zoomInput.addEventListener("input", () => {
  zoomU.value = Number(zoomInput.value);
  zoomVal.textContent = zoomU.value.toFixed(2);
});
alphaInput.addEventListener("input", () => {
  material.setAlpha(Number(alphaInput.value));
  alphaVal.textContent = Number(alphaInput.value).toFixed(2);
});
colorInput.addEventListener("input", () =>
  material.setBaseColor(colorInput.value),
);
metalInput.addEventListener("input", () => {
  material.setMetalness(Number(metalInput.value));
  metalVal.textContent = Number(metalInput.value).toFixed(2);
});
roughInput.addEventListener("input", () => {
  material.setRoughness(Number(roughInput.value));
  roughVal.textContent = Number(roughInput.value).toFixed(2);
});
twoSidedInput.addEventListener("change", () =>
  material.setTwoSided(twoSidedInput.checked),
);
proxyInput.addEventListener("change", () =>
  screen.setProxyVisible(proxyInput.checked),
);
clipInput.addEventListener("change", () =>
  screen.setClipVisible(clipInput.checked),
);
lightInputs.forEach((input, i) =>
  input.addEventListener("change", () =>
    screen.setLightVisible(i, input.checked),
  ),
);

window.addEventListener("resize", () => {
  screen.resize();
  controls.handleResize();
});

// --- init ---
screen.setProxyVisible(proxyInput.checked);
screen.setClipVisible(clipInput.checked);
lightInputs.forEach((input, i) => screen.setLightVisible(i, input.checked));
material.setBaseColor(colorInput.value);
material.setMetalness(Number(metalInput.value));
material.setRoughness(Number(roughInput.value));
material.setAlpha(Number(alphaInput.value));
material.setTwoSided(twoSidedInput.checked);
zoomVal.textContent = Number(zoomInput.value).toFixed(2);
alphaVal.textContent = Number(alphaInput.value).toFixed(2);
metalVal.textContent = Number(metalInput.value).toFixed(2);
roughVal.textContent = Number(roughInput.value).toFixed(2);

rebuild();

// Force one synchronous compile+render so shader-compile errors surface early.
try {
  await screen.renderer.render(screen.scene, screen.camera);
  document.documentElement.dataset.status = "rendered";
} catch (e) {
  document.documentElement.dataset.status =
    "error: " + (e instanceof Error ? e.message : String(e));
  console.error(e);
}

let frameCount = 0;
screen.renderer.setAnimationLoop(() => {
  controls.update();
  screen.renderer.render(screen.scene, screen.camera);
  if (++frameCount === 3) document.documentElement.dataset.status = "rendered";
});
