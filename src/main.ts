import { uniform, float } from "three/tsl";
import type UniformNode from "three/src/nodes/core/UniformNode.js";
import { MeshBasicNodeMaterial, BackSide } from "three/webgpu";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import Stats from "stats.js";
import { Raycaster, Vector2, type Mesh } from "three";

import { parseProgram, ParseError, ErrorCode } from "./expression/parser";
import { collectParams } from "./expression/ast";
import { polyDegree } from "./expression/degree";
import { differentiateProgram } from "./expression/differentiate";
import {
  buildInterpolation,
  quadraticClipMatrix,
  type NodeType,
} from "./algorithm/interpolation";
import { buildSurfaceColorNode } from "./surface-node";
import {
  demoSurfaceSpecs,
  makeSurfaceSpec,
  type SurfaceSpec,
} from "./surface-spec";
import { SurfaceRow } from "./surface-row";
import {
  applyStoredMaterial,
  loadSettings,
  saveSettings,
  serializeSurface,
} from "./persistence";
import {
  AAMode,
  SSAA_SAMPLE_LEVEL_MAX,
  createScreenRenderer,
} from "./renderer";
import { ParameterPanel } from "./ui";
import { PRESET_GROUPS } from "./presets";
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
const surfacesEl = document.getElementById("surfaces")!;
const addSurfaceBtn = document.getElementById(
  "add-surface",
) as HTMLButtonElement;
const surfaceRowTemplate = document.getElementById(
  "surface-row-template",
) as HTMLTemplateElement;
const presetSelect = document.getElementById("preset") as HTMLSelectElement;
const sharedDefsInput = document.getElementById(
  "shared-defs",
) as HTMLInputElement;
const errorEl = document.getElementById("error")!;
const paramsEl = document.getElementById("params")!;
const zoomInput = document.getElementById("zoom") as HTMLInputElement;
const proxyInput = document.getElementById("show-proxy") as HTMLInputElement;
const clipInput = document.getElementById("show-clip") as HTMLInputElement;
const referenceInput = document.getElementById(
  "show-reference",
) as HTMLInputElement;
const benchmarkInput = document.getElementById("benchmark") as HTMLInputElement;
const bgColorInput = document.getElementById("bg-color") as HTMLInputElement;
const bgOpacityInput = document.getElementById(
  "bg-opacity",
) as HTMLInputElement;
const bgOpacityVal = document.getElementById("bg-opacity-val")!;
const aaSelect = document.getElementById("antialias") as HTMLSelectElement;
const ssaaLevelInput = document.getElementById(
  "ssaa-level",
) as HTMLInputElement;
const ssaaLevelVal = document.getElementById("ssaa-level-val")!;
const lightInputs = [0, 1, 2].map(
  (i) => document.getElementById(`show-light-${i}`) as HTMLInputElement,
);
const manipulateInput = document.getElementById(
  "manipulate",
) as HTMLInputElement;
const nodesSelect = document.getElementById("nodes") as HTMLSelectElement;
const approxDegInput = document.getElementById(
  "approx-degree",
) as HTMLInputElement;
const approxDegVal = document.getElementById("approx-degree-val")!;
const approxNote = document.getElementById("approx-note")!;
const toleranceInput = document.getElementById("tolerance") as HTMLInputElement;
const maxIterInput = document.getElementById("max-iter") as HTMLInputElement;

const zoomVal = document.getElementById("zoom-val")!;
const toleranceVal = document.getElementById("tolerance-val")!;
const maxIterVal = document.getElementById("max-iter-val")!;

// Populate the preset dropdown from src/presets.ts. `parameters`/`zoom` land
// in the option's dataset (parameters JSON-encoded) so the change handler
// below stays declarative.
for (const group of PRESET_GROUPS) {
  const optgroup = document.createElement("optgroup");
  optgroup.label = group.label;
  for (const preset of group.presets) {
    const option = document.createElement("option");
    option.value = preset.expression;
    option.textContent = preset.name;
    if (preset.parameters !== undefined)
      option.dataset.params = JSON.stringify(preset.parameters);
    if (preset.zoom !== undefined) option.dataset.zoom = String(preset.zoom);
    optgroup.appendChild(option);
  }
  presetSelect.appendChild(optgroup);
}

// --- persistent uniforms / state (shared across rebuilds) ---
const zoomU = uniform(Number(zoomInput.value));
// Bisection tolerance: value-level float uniform. The slider stores the
// base-10 exponent (tolExp), so the uniform holds 10^tolExp.
const toleranceU = uniform(Math.pow(10, Number(toleranceInput.value)));

// --- versioned persistence (ticket 05) ---
// Load BEFORE building specs/rows so restored values shape the UI. Missing
// or mismatched version deletes the entry and shows a dismissible notice;
// legacy keys (e.g. tsl.material.linkState) are left orphaned, never read.
const noticeEl = document.getElementById("notice")!;
function showNotice(text: string): void {
  noticeEl.textContent = text + " ";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "×";
  dismiss.title = "dismiss";
  dismiss.addEventListener("click", () => (noticeEl.style.display = "none"));
  noticeEl.appendChild(dismiss);
  noticeEl.style.display = "flex";
}
const loaded = loadSettings(localStorage);
let restoredZoom: number | null = null;
let restoredLinkStates:
  | {
      baseColor: boolean;
      metalness: boolean;
      roughness: boolean;
      alpha: boolean;
    }[]
  | null = null;
let restoredSharedDefs = "";
let restoredSpecs: SurfaceSpec[] | null = null;
let restoredEnabled: boolean[] | null = null;
if (loaded.kind === "reset") {
  showNotice(loaded.notice);
} else if (loaded.kind === "restored") {
  const s = loaded.settings;
  restoredZoom = s.zoom;
  restoredSharedDefs = s.sharedDefs ?? "";
  restoredSpecs = s.surfaces.map((surf) => {
    const spec = makeSurfaceSpec(surf.expression, undefined, surf.approxDegree);
    spec.enabled.value = surf.enabled;
    applyStoredMaterial(spec, surf.material);
    return spec;
  });
  restoredEnabled = s.surfaces.map((surf) => surf.enabled);
  restoredLinkStates = s.surfaces.map((surf) => surf.material.linkState);
}

// The surface list: rebuild() consumes all specs. Each spec has a SurfaceRow
// in the UI (surface-row.ts): expression edits are structural, enable and
// material edits are value-level.
const surfaceSpecs: SurfaceSpec[] = restoredSpecs ?? demoSurfaceSpecs();
const surfaceRows: SurfaceRow[] = [];
// The active row receives preset selections and drives the reference sphere's
// front material. Clicking/focusing a row's expression activates it.
let activeIndex = 0;
const paramUniforms = new Map<string, UniformNode<"float", number>>();
const B3 = quadraticClipMatrix();

let nodeType: NodeType = nodesSelect.value as NodeType;
// Per-surface approxDegree lives on each spec; the global slider writes the
// active row's value until ticket 06 lands per-row inputs.
let approxDegree = Number(approxDegInput.value);
for (const spec of surfaceSpecs) spec.approxDegree = approxDegree;
// Bisection iteration cap: structural — changing it rebuilds the shader
// (it is the runtime Loop's build-time bound).
let maxIterations = Math.round(Number(maxIterInput.value));
let currentMaterial: MeshBasicNodeMaterial | null = null;

function addSurfaceRow(spec: SurfaceSpec): SurfaceRow {
  const index = surfaceRows.length;
  const row = new SurfaceRow({
    spec,
    index,
    template: surfaceRowTemplate,
    onStructural: () => rebuild(),
    onValue: () => {
      requestRender();
      persist();
    },
    onDelete: () => {
      const i = surfaceRows.indexOf(row);
      if (i < 0) return;
      surfaceSpecs.splice(i, 1);
      surfaceRows.splice(i, 1);
      row.root.remove();
      surfaceRows.forEach((r, j) => r.setIndex(j));
      if (surfaceSpecs.length === 0) {
        // Keep at least one row so the UI is never empty; fresh default.
        const fresh = makeSurfaceSpec("x^2+y^2+z^2-1");
        surfaceSpecs.push(fresh);
        addSurfaceRow(fresh);
      }
      setActive(Math.min(activeIndex, surfaceSpecs.length - 1));
      rebuild();
    },
    onActivate: () => setActive(surfaceRows.indexOf(row)),
  });
  surfaceRows.push(row);
  surfacesEl.appendChild(row.root);
  row.setIndex(index);
  return row;
}

/** Persist the full scene state (debounced — rebuilds and slider drags). */
let persistTimer: number | undefined;
function persist(): void {
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    saveSettings(localStorage, {
      sharedDefs: sharedDefsInput.value,
      zoom: zoomU.value,
      surfaces: surfaceSpecs.map((spec, i) => {
        const s = serializeSurface(spec);
        const links = surfaceRows[i]?.getLinkState();
        if (links) s.material.linkState = { ...links };
        return s;
      }),
    });
  }, 250);
}

function setActive(index: number): void {
  activeIndex = index;
  surfaceRows.forEach((r, i) => r.setActive(i === index));
  const spec = surfaceSpecs[index];
  if (spec) screen.setReferenceMaterial(spec.material);
}

for (const spec of surfaceSpecs) addSurfaceRow(spec);
// Apply restored per-row UI state (enable checkbox, link toggles).
if (restoredLinkStates && restoredEnabled)
  surfaceRows.forEach((row, i) => {
    row.setEnabled(restoredEnabled![i]);
    row.setLinkState(restoredLinkStates![i]);
  });
if (restoredSharedDefs) sharedDefsInput.value = restoredSharedDefs;

addSurfaceBtn.addEventListener("click", () => {
  const spec = makeSurfaceSpec("x^2+y^2+z^2-1");
  surfaceSpecs.push(spec);
  const row = addSurfaceRow(spec);
  setActive(surfaceRows.length - 1);
  row.setActive(true);
  rebuild();
});

const panel = new ParameterPanel(paramsEl, (name, value) => {
  const u = paramUniforms.get(name);
  if (u) u.value = value;
  requestRender();
});

// --- on-demand rendering ---
// The animation loop stays installed (TrackballControls damping needs a
// per-frame `controls.update()`), but `renderer.render()` only runs when the
// dirty flag is set. `requestRender()` is a function declaration so every
// invalidation site can call it regardless of definition order.
let needsRender = true; // first loop frame renders
function requestRender(): void {
  needsRender = true;
}

// Fullscreen toggle reference (may be created later). Declared early so helper
// functions below can reference it without TDZ errors.
// Fullscreen toggle reference. Actual element and wiring created below once
// panel DOM is available.
let _fullscreenToggle: HTMLButtonElement | null = null;

// Panel collapse toggle. persistent key: "tsl.panel.collapsed"
// Keep DOM id lookups local to avoid colliding with `panel` ParameterPanel
const _panelRoot = document.getElementById("panel");
const _panelToggle = document.getElementById(
  "panel-toggle",
) as HTMLButtonElement | null;
// Fullscreen toggle button present in DOM (index.html). Wire reference.
_fullscreenToggle = document.getElementById(
  "fullscreen-toggle",
) as HTMLButtonElement | null;
// Wire fullscreen behaviors after element creation
function isFullscreen(): boolean {
  return !!document.fullscreenElement;
}

async function enterFullscreen(): Promise<void> {
  const el = document.documentElement as HTMLElement;
  if (el.requestFullscreen) await el.requestFullscreen();
}

async function exitFullscreen(): Promise<void> {
  if (document.exitFullscreen) await document.exitFullscreen();
}

function updateFullscreenButtonState() {
  const pressed = String(isFullscreen());
  if (_fullscreenToggle)
    _fullscreenToggle.setAttribute("aria-pressed", pressed);
  requestRender();
}

if (_fullscreenToggle) {
  _fullscreenToggle.addEventListener("click", async () => {
    try {
      if (isFullscreen()) await exitFullscreen();
      else await enterFullscreen();
    } catch {}
    updateFullscreenButtonState();
  });
  window.addEventListener("fullscreenchange", updateFullscreenButtonState);
  updateFullscreenButtonState();
}
// Transition handler ref to remove listeners when toggling rapidly
let _panelTransitionHandler: ((ev: TransitionEvent) => void) | null = null;

/**
 * Toggle panel collapsed state.
 * opts.persist=true will write the user preference to localStorage.
 * opts.animate=false will suppress the animating class and listener.
 */
function setPanelCollapsed(
  collapsed: boolean,
  opts?: { persist?: boolean; animate?: boolean },
) {
  if (!_panelRoot || !_panelToggle) return;
  const animate = opts?.animate ?? true;

  // remove any previous handler to avoid leaks when toggling quickly
  if (_panelTransitionHandler) {
    _panelRoot.removeEventListener(
      "transitionend",
      _panelTransitionHandler as EventListener,
    );
    _panelTransitionHandler = null;
  }

  if (animate) _panelRoot.classList.add("animating");
  _panelRoot.classList.toggle("collapsed", collapsed);
  _panelToggle.setAttribute("aria-expanded", String(!collapsed));

  try {
    if (opts?.persist !== false)
      localStorage.setItem("tsl.panel.collapsed", collapsed ? "1" : "0");
  } catch {}

  requestRender();

  if (animate) {
    _panelTransitionHandler = (ev: TransitionEvent) => {
      if (ev.target !== _panelRoot) return;
      // On open, max-height finishes last; on close, width finishes last.
      if (!collapsed && ev.propertyName === "max-height") {
        _panelRoot.classList.remove("animating");
        if (_panelTransitionHandler) {
          _panelRoot.removeEventListener(
            "transitionend",
            _panelTransitionHandler as EventListener,
          );
          _panelTransitionHandler = null;
        }
      }
      if (collapsed && ev.propertyName === "width") {
        _panelRoot.classList.remove("animating");
        if (_panelTransitionHandler) {
          _panelRoot.removeEventListener(
            "transitionend",
            _panelTransitionHandler as EventListener,
          );
          _panelTransitionHandler = null;
        }
      }
    };
    _panelRoot.addEventListener(
      "transitionend",
      _panelTransitionHandler as EventListener,
    );
  }
}

if (_panelToggle && _panelRoot) {
  let userCollapsed = false; // explicit user preference
  let autoCollapsed = false; // auto-hide flag
  let pointerInsidePanel = false; // true while mouse/pointer is inside the panel
  let inactivityTimer: number | undefined;
  const PANEL_STORAGE_KEY = "tsl.panel.collapsed";

  function clearInactivityTimer() {
    if (inactivityTimer !== undefined) {
      clearTimeout(inactivityTimer);
      inactivityTimer = undefined;
    }
  }

  function resetInactivityTimer() {
    clearInactivityTimer();
    if (userCollapsed) return; // respect explicit user collapse
    inactivityTimer = window.setTimeout(() => {
      if (_panelRoot && !_panelRoot.classList.contains("collapsed")) {
        // auto-hide should not overwrite stored user preference
        setPanelCollapsed(true, { persist: false });
        autoCollapsed = true;
      }
    }, 10000);
  }

  _panelToggle.addEventListener("click", () => {
    const collapsed = !_panelRoot!.classList.contains("collapsed");
    setPanelCollapsed(collapsed);
    userCollapsed = collapsed;
    // user explicitly opened the panel: clear any auto-collapsed state so
    // future activity can restart the inactivity timer as expected.
    if (!collapsed) {
      autoCollapsed = false;
      resetInactivityTimer();
    } else clearInactivityTimer();
  });

  try {
    const saved = localStorage.getItem(PANEL_STORAGE_KEY);
    if (saved === "1") {
      userCollapsed = true;
      setPanelCollapsed(true, { persist: false });
    }
  } catch {}

  // keyboard shortcut: 'p' toggles panel. ignore when focus in editable fields
  window.addEventListener("keydown", (e) => {
    const t = document.activeElement as Element | null;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        (t as HTMLElement).isContentEditable ||
        t.tagName === "SELECT")
    )
      return;
    if (e.key === "p" || e.key === "P") {
      e.preventDefault();
      const collapsed = !_panelRoot.classList.contains("collapsed");
      setPanelCollapsed(collapsed);
      userCollapsed = collapsed;
      if (!collapsed) {
        autoCollapsed = false;
        resetInactivityTimer();
      } else clearInactivityTimer();
    }
  });

  // keyboard shortcut: 'f' toggles fullscreen. ignore when focus in editable
  // fields. Mirrors click handler below.
  window.addEventListener("keydown", (e) => {
    const t = document.activeElement as Element | null;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        (t as HTMLElement).isContentEditable ||
        t.tagName === "SELECT")
    )
      return;
    if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      if (_fullscreenToggle) _fullscreenToggle.click();
    }
  });

  const activityEvents = [
    "pointermove",
    "mousemove",
    "keydown",
    "wheel",
    "touchstart",
    "mousedown",
  ];
  function onUserActivity() {
    // If the pointer is within the panel, keep it open — do not restart the
    // inactivity timer or allow activity to reopen/affect auto-collapse. This
    // ensures the panel remains visible while the user is interacting with
    // controls inside it.
    if (pointerInsidePanel) return;

    // If panel was auto-collapsed, do not reopen on activity. Keep hidden
    // until user explicitly toggles it. If panel is visible, refresh timer.
    if (autoCollapsed && !userCollapsed) return;
    if (_panelRoot && !_panelRoot.classList.contains("collapsed"))
      resetInactivityTimer();
  }
  for (const ev of activityEvents)
    window.addEventListener(ev, onUserActivity, { passive: true });

  // Keep the panel open while the pointer is inside it. Clearing the
  // inactivity timer on entry prevents the auto-hide from firing while the
  // user is interacting; restarting it on leave resumes the usual behavior.
  _panelRoot.addEventListener("pointerenter", () => {
    pointerInsidePanel = true;
    clearInactivityTimer();
  });
  _panelRoot.addEventListener("pointerleave", () => {
    pointerInsidePanel = false;
    // Only restart the timer if the panel is open and the user hasn't
    // explicitly collapsed it.
    if (!_panelRoot.classList.contains("collapsed") && !userCollapsed)
      resetInactivityTimer();
  });

  // initialize pointerInsidePanel based on current hover state. If the
  // pointer is already within the panel when we attach listeners, don't
  // start the inactivity timer so the panel won't auto-hide immediately.
  try {
    pointerInsidePanel = _panelRoot.matches(":hover");
  } catch {}
  if (pointerInsidePanel) {
    clearInactivityTimer();
  } else if (!userCollapsed) resetInactivityTimer();

  // It's possible the browser hasn't applied the :hover state yet when this
  // script runs (pointer started inside the panel before load). Re-check on
  // the next animation frame and on the first pointermove to robustly detect
  // that case and prevent the panel auto-hiding immediately.
  requestAnimationFrame(() => {
    try {
      if (_panelRoot.matches(":hover")) {
        pointerInsidePanel = true;
        clearInactivityTimer();
      }
    } catch {}
  });

  const firstPointerMoveHandler = (e: PointerEvent) => {
    try {
      const r = _panelRoot.getBoundingClientRect();
      const inside =
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom;
      if (inside) {
        pointerInsidePanel = true;
        clearInactivityTimer();
      } else {
        pointerInsidePanel = false;
        if (!_panelRoot.classList.contains("collapsed") && !userCollapsed)
          resetInactivityTimer();
      }
    } catch {}
    // remove this one-shot handler
    window.removeEventListener(
      "pointermove",
      firstPointerMoveHandler as EventListener,
      { capture: true },
    );
  };
  window.addEventListener(
    "pointermove",
    firstPointerMoveHandler as EventListener,
    { capture: true, passive: true },
  );
}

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

/** Rebuild the surface material from the current specs (structural change). */
function rebuild(): void {
  try {
    // Shared definitions: parsed once, prepended to every row's source. A
    // row defining the same name errors as DuplicateName (row-local defs are
    // allowed only when they don't collide with the shared block). The dummy
    // `0` main satisfies parseProgram; only the defs are used.
    const sharedSrc = sharedDefsInput.value.trim();
    const sharedDefs = sharedSrc
      ? parseProgram(sharedSrc + (sharedSrc.endsWith(";") ? "0" : ";0")).defs
      : [];
    const sharedNames = sharedDefs.map((d) => d.name);

    // Per-spec analysis: parse, degree, params, gradient. Each row parses as
    // `shared defs + row source`, so shared refs classify and differentiate
    // as part of the row's program (bodies stay shared via `name$d{v}` def
    // refs — never inlined; each surface emits them once per eval call).
    const analyzed = surfaceSpecs.map((spec) => {
      const src = sharedDefs.length
        ? sharedSrc + (sharedSrc.endsWith(";") ? "" : ";") + spec.expression
        : spec.expression;
      const prog = parseProgram(src);
      const expr = prog.expr;
      if (expr.type === "constant")
        throw new ParseError(
          "Expression must contain x, y or z (degree ≥ 1).",
          ErrorCode.NotASurface,
        );
      const ast = expr.node;
      // Resolve sub-expression refs to their definition bodies (analytic
      // passes only — degree, params, gradient; TSL compilation never
      // substitutes).
      const defMap = new Map(prog.defs.map((d) => [d.name, d.expr.node]));
      const resolve = (n: string) => defMap.get(n);
      // General (non-polynomial) expressions are approximated by a
      // fixed-degree polynomial interpolant along each ray; N is the
      // configurable fallback.
      const N = polyDegree(ast, resolve) ?? spec.approxDegree;
      // Differentiate the whole program, memoizing each def's derivative per
      // variable into synthesized `name$d{v}` defs (reverse-mode applied
      // statically). Append them after the user defs so the shader emits each
      // def's derivative once as a shared var instead of inlining per ref.
      const userDefs = prog.defs.map((d) => ({
        name: d.name,
        node: d.expr.node,
      }));
      const { grad: gradAst, derivDefs } = differentiateProgram(userDefs, ast);
      const interp = buildInterpolation(nodeType, N);
      const paramNames = [...collectParams(ast, new Set(), resolve)];
      return {
        spec,
        expr,
        ast,
        gradAst,
        defs: [...userDefs, ...derivDefs],
        N,
        interp,
        paramNames,
      };
    });

    // Params over shared defs too: a slider exists for any identifier used in
    // the shared block even before a row references it.
    const sharedParamNames = sharedDefs.flatMap((d) => [
      ...collectParams(d.expr.node, new Set(), (n) =>
        sharedNames.includes(n)
          ? sharedDefs.find((s) => s.name === n)?.expr.node
          : undefined,
      ),
    ]);

    // UI: per-row degree display; the global approx-note shows when any row
    // uses the fallback degree.
    let anyGeneral = false;
    analyzed.forEach((a, i) => {
      const general = a.expr.type === "general";
      anyGeneral ||= general;
      surfaceRows[i]?.setDegree(general ? `∞ (${a.N})` : String(a.N));
    });
    approxNote.style.display = anyGeneral ? "" : "none";

    const paramNames = [
      ...new Set([
        ...analyzed.flatMap((a) => a.paramNames),
        ...sharedParamNames,
      ]),
    ].sort();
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

    // Build the color node over the whole spec list (the nsign-sum union;
    // ADR-0001).
    const surf = buildSurfaceColorNode({
      surfaces: analyzed.map((a) => ({
        ast: a.ast,
        gradAst: a.gradAst,
        defs: a.defs,
        material: a.spec.material,
        enabled: a.spec.enabled,
        degree: a.interp.degree,
        nodes: a.interp.nodes,
        B: a.interp.B,
      })),
      params: paramNodes,
      zoom: zoomU,
      sceneLights: screen.lights,
      ambient: screen.ambient,
      B3,
      tolerance: toleranceU,
      maxIterations,
    });

    const mat = new MeshBasicNodeMaterial();
    mat.colorNode = surf.rgb;
    mat.opacityNode = surf.a;
    // Lighting is fully evaluated inside colorNode (buildLightsNode). Disable
    // the material-level lighting pass: MeshBasicNodeMaterial defaults
    // lights=true, which builds the scene lights node a second time and
    // re-adds the ambient irradiance into the shared lighting globals —
    // the indirect diffuse term would be counted twice.
    mat.lights = false;
    mat.transparent = true;
    // write hit depth (surface-node assigns the built-in depth output) so
    // wireframe overlays and future scene objects occlude correctly
    mat.depthWrite = true;
    // Render the back side to avoid clipping parts of the surface geometry
    // when the box intersects with the camera's near plane.
    mat.side = BackSide;

    screen.setMaterial(mat);
    if (currentMaterial) currentMaterial.dispose();
    currentMaterial = mat;
    showError(null);
    requestRender();
    persist();
  } catch (e) {
    showError(e);
  }
}

// --- bootstrap ---
const placeholder = new MeshBasicNodeMaterial();
placeholder.colorNode = float(0);
const screen = await createScreenRenderer(
  view,
  placeholder,
  surfaceSpecs[activeIndex].material,
);
// Default parameter values that a preset would normally apply (main.ts only
// writes them on preset change; bootstrap sets them here).
panel.setValue("a", 1);
// Side-by-side comparison layout: with the reference sphere on (at x=+1.4),
// shift the proxy box left so both are fully visible. Box-local space is
// unaffected (the surface lives in the box's local frame).
function applyCompareLayout(): void {
  screen.mesh.position.set(referenceInput.checked ? -1.4 : 0, 0, 0);
}
const controls = new TrackballControls(screen.camera, view);
controls.target.set(0, 0, 0);

// FPS meter: stats.js (mrdoob, the de-facto standard with three.js).
// FPS panel only, positioned top-right (see index.html) to clear #panel.
// Shown only while benchmarking (the benchmark checkbox below).
const stats = new Stats();
stats.showPanel(0);
document.body.appendChild(stats.dom);
function applyBenchmarkMode(): void {
  stats.dom.style.display = benchmarkInput.checked ? "" : "none";
}
benchmarkInput.addEventListener("change", applyBenchmarkMode);
applyBenchmarkMode();

// AA mode dropdown + SSAA sample-level slider. Both are value-level: the
// mode swaps the pipeline's outputNode chain, the level mutates the SSAA
// node's sampleLevel — no rebuild. The slider only matters in SSAA mode,
// so it disables otherwise.
function ssaaLevelText(): string {
  const level = Number(ssaaLevelInput.value);
  return `${level} (${Math.pow(2, level)} samples)`;
}
function applyAAUIState(): void {
  const mode = aaSelect.value as AAMode;
  ssaaLevelInput.disabled = mode !== AAMode.ssaa;
}
aaSelect.addEventListener("change", () => {
  applyAAUIState();
  requestRender();
});
ssaaLevelInput.max = String(SSAA_SAMPLE_LEVEL_MAX);
ssaaLevelInput.addEventListener("input", () => {
  const level = Math.round(Number(ssaaLevelInput.value));
  ssaaLevelInput.value = String(level);
  ssaaLevelVal.textContent = ssaaLevelText();
  screen.setSSAASampleLevel(level);
  requestRender();
});
ssaaLevelVal.textContent = ssaaLevelText();
applyAAUIState();
screen.setSSAASampleLevel(Number(ssaaLevelInput.value));

// --- light manipulation gizmo ---
// One TransformControls, attached on demand to a light marker (the proxy
// spheres in renderer.ts). Rotate+translate both allowed; only the marker's
// normalized position matters — it IS the world-space light direction. The
// marker shares its position with the matching DirectionalLight, so moving it
// updates the real rig (value-level change, no rebuild).
const tcontrols = new TransformControls(
  screen.camera,
  screen.renderer.domElement,
);
const tcontrolsHelper = tcontrols.getHelper();
screen.scene.add(tcontrolsHelper);
tcontrols.detach();

function syncLightFromMarker(marker: Mesh): void {
  const i = marker.userData.lightIndex as number;
  // DirectionalLight shines from light.position toward target (the origin);
  // the normalized position IS the light direction.
  screen.lights[i].position.copy(marker.position);
}
tcontrols.addEventListener("objectChange", () => {
  const obj = tcontrols.object;
  if (obj) syncLightFromMarker(obj as Mesh);
  requestRender();
});
tcontrols.addEventListener("dragging-changed", (e) => {
  // never let the gizmo and the trackball fight over the same drag
  controls.enabled = !e.value && !manipulateInput.checked;
  requestRender();
});

// The gizmo highlights the hovered handle (and its markers may sit under the
// cursor) without dispatching any event — visible today only because we used
// to render every frame. Only relevant in manipulate mode; the flag coalesces
// the stream of pointermove events into a single render per frame.
screen.renderer.domElement.addEventListener("pointermove", () => {
  if (manipulateInput.checked) requestRender();
});

// Click-to-select: in manipulate mode, pick a visible marker to attach the
// gizmo; clicking empty space detaches.
const raycaster = new Raycaster();
const pointer = new Vector2();
screen.renderer.domElement.addEventListener("pointerdown", (e) => {
  if (!manipulateInput.checked || tcontrols.dragging) return;
  const el = screen.renderer.domElement;
  const rect = el.getBoundingClientRect();
  pointer.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointer, screen.camera);
  const hits = raycaster.intersectObjects(
    screen.lightMarkers.filter((m) => m.visible),
  );
  if (hits.length > 0) tcontrols.attach(hits[0].object);
  else tcontrols.detach();
  requestRender(); // gizmo appeared/disappeared
});

function applyManipulateMode(): void {
  if (manipulateInput.checked) {
    // markers are the handles — force them visible while manipulating
    controls.enabled = false;
    lightInputs.forEach((_, i) => screen.setLightVisible(i, true));
  } else {
    tcontrols.detach();
    controls.enabled = true;
    lightInputs.forEach((input, i) => screen.setLightVisible(i, input.checked));
  }
  requestRender(); // markers/gizmo visibility changed
}
manipulateInput.addEventListener("change", applyManipulateMode);

// --- control wiring ---
// Shared defs: structural (can shift any surface's degree/params).
sharedDefsInput.addEventListener("change", () => rebuild());
// Presets write into the ACTIVE row only (not the whole list).
presetSelect.addEventListener("change", () => {
  const opt = presetSelect.selectedOptions[0];
  if (!opt || !opt.value) return;
  const row = surfaceRows[activeIndex];
  if (row) row.setExpression(opt.value);
  // data-zoom is an offset on the slider's default (0.5), matching the old
  // SURFER convention (zoom slider range here is [0.05, 2]).
  if (opt.dataset.zoom !== undefined) {
    const z = Math.min(2, Math.max(0.05, 0.5 + Number(opt.dataset.zoom)));
    zoomInput.value = String(z);
    zoomU.value = z;
    zoomVal.textContent = z.toFixed(2);
  }
  // Preset the conventional parameter values (data-params, JSON); rebuild()'s
  // panel.sync picks them up for the sliders and the uniforms.
  if (opt.dataset.params !== undefined) {
    const params = JSON.parse(opt.dataset.params) as Record<string, number>;
    for (const [name, value] of Object.entries(params))
      panel.setValue(name, value);
  }
  rebuild();
});
nodesSelect.addEventListener("change", () => {
  nodeType = nodesSelect.value as NodeType;
  rebuild();
});
// Structural: the approximation degree is baked into the shader as the
// build-time constant N, so rebuild live on slider move (input) — not just
// on release (change).
approxDegInput.addEventListener("input", () => {
  const v = Math.round(Number(approxDegInput.value));
  const clamped = Math.min(16, Math.max(2, v));
  approxDegInput.value = String(clamped);
  approxDegVal.textContent = String(clamped);
  if (clamped !== approxDegree) {
    approxDegree = clamped;
    // Per-row inputs land in ticket 06; today the slider writes every spec's
    // fallback degree (the common case is editing one row at a time).
    for (const spec of surfaceSpecs) spec.approxDegree = clamped;
    rebuild();
  }
});
// Structural: maxIterations is the runtime Loop's build-time bound, so each
// knob move rebuilds the shader (input, live) — not just on release.
maxIterInput.addEventListener("input", () => {
  const v = Math.round(Number(maxIterInput.value));
  const clamped = Math.min(32, Math.max(0, v));
  maxIterInput.value = String(clamped);
  maxIterVal.textContent = String(clamped);
  if (clamped !== maxIterations) {
    maxIterations = clamped;
    rebuild();
  }
});

zoomInput.addEventListener("input", () => {
  zoomU.value = Number(zoomInput.value);
  zoomVal.textContent = zoomU.value.toFixed(2);
  requestRender();
  persist();
});
// Value-level: tolerance is a float uniform (slider stores the base-10
// exponent). No rebuild.
toleranceInput.addEventListener("input", () => {
  toleranceU.value = Math.pow(10, Number(toleranceInput.value));
  toleranceVal.textContent = toleranceU.value.toExponential(1);
  requestRender();
});
proxyInput.addEventListener("change", () => {
  screen.setProxyVisible(proxyInput.checked);
  requestRender();
});
clipInput.addEventListener("change", () => {
  screen.setClipVisible(clipInput.checked);
  requestRender();
});
referenceInput.addEventListener("change", () => {
  screen.setReferenceVisible(referenceInput.checked);
  applyCompareLayout();
  requestRender();
});
lightInputs.forEach((input, i) =>
  input.addEventListener("change", () => {
    screen.setLightVisible(i, input.checked);
    requestRender();
  }),
);

// Background: value-level (renderer clear color/alpha). Alpha < 1 lets the
// page background show through the alpha:true canvas.
function applyBackground(): void {
  const a = Number(bgOpacityInput.value);
  bgOpacityVal.textContent = a.toFixed(2);
  screen.setBackground(bgColorInput.value, a);
  requestRender();
}
bgColorInput.addEventListener("input", applyBackground);
bgOpacityInput.addEventListener("input", applyBackground);

window.addEventListener("resize", () => {
  screen.resize();
  controls.handleResize();
  requestRender();
});

// --- init ---
// Material DOM values are initialized by each SurfaceRow from its spec's
// uniforms (SurfaceRow constructor); link state is per-row (not persisted
// yet — ticket 05 lands versioned storage).
screen.setProxyVisible(proxyInput.checked);
screen.setClipVisible(clipInput.checked);
screen.setReferenceVisible(referenceInput.checked);
applyCompareLayout();
lightInputs.forEach((input, i) => screen.setLightVisible(i, input.checked));
applyManipulateMode();
applyBackground();
setActive(0);
if (restoredZoom !== null) {
  const z = Math.min(2, Math.max(0.05, restoredZoom));
  zoomInput.value = String(z);
  zoomU.value = z;
}
zoomVal.textContent = Number(zoomInput.value).toFixed(2);
toleranceVal.textContent = Math.pow(
  10,
  Number(toleranceInput.value),
).toExponential(1);
maxIterVal.textContent = String(Math.round(Number(maxIterInput.value)));
approxDegVal.textContent = String(Math.round(Number(approxDegInput.value)));

rebuild();

// Force one synchronous compile+render so shader-compile errors surface early.
try {
  screen.renderPipeline.render();
  document.documentElement.dataset.status = "rendered";
} catch (e) {
  document.documentElement.dataset.status =
    "error: " + (e instanceof Error ? e.message : String(e));
  console.error(e);
}

// Camera moved (pointer drag or a damping step — `change` fires from inside
// `controls.update()` exactly when the camera transform changed).
controls.addEventListener("change", requestRender);

// --- capture UI wiring ---
const capWidthInput = document.getElementById(
  "capture-width",
) as HTMLInputElement | null;
const capHeightInput = document.getElementById(
  "capture-height",
) as HTMLInputElement | null;
const capSSAAInput = document.getElementById(
  "capture-ssaa-level",
) as HTMLInputElement | null;
const capSSAAVal = document.getElementById("capture-ssaa-level-val")!;
const showCapButton = document.getElementById(
  "show-capture-button",
) as HTMLButtonElement | null;
const downloadCapButton = document.getElementById(
  "download-capture-button",
) as HTMLButtonElement | null;

if (showCapButton && downloadCapButton && capWidthInput && capHeightInput) {
  async function capture(callback: (pngBlob: Blob) => void): Promise<void> {
    showCapButton!.disabled = true;
    downloadCapButton!.disabled = true;
    try {
      const w = Math.max(1, Math.round(Number(capWidthInput!.value) || 512));
      const h = Math.max(1, Math.round(Number(capHeightInput!.value) || 512));
      const ssaaLevel = capSSAAInput ? Number(capSSAAInput.value) : undefined;
      const pngBlob = await screen.capturePng(w, h, { ssaaLevel });
      callback(pngBlob);
      showError(null);
    } catch (e) {
      showError(e);
    } finally {
      showCapButton!.disabled = false;
      downloadCapButton!.disabled = false;
      requestRender();
    }
  }

  function open(blob: Blob) {
    const pngObjectUrl = URL.createObjectURL(blob);
    window
      .open(pngObjectUrl, "_blank")
      ?.addEventListener("load", () => URL.revokeObjectURL(pngObjectUrl));
  }

  function save(blob: Blob, filename: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function saveWithTimestamp(blob: Blob) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `tsl-surf-${timestamp}.png`;
    return save(blob, filename);
  }

  showCapButton.addEventListener("click", async () => capture(open));
  downloadCapButton.addEventListener("click", async () =>
    capture(saveWithTimestamp),
  );
}

if (capSSAAInput) {
  // capSSAAInput is non-null inside this block; use non-null assertion inside
  // nested functions/closures so TypeScript doesn't complain about capture.
  function capSSAAText(): string {
    const level = Math.round(Number(capSSAAInput!.value));
    return `${level} (${Math.pow(2, level)} samples)`;
  }
  capSSAAInput.max = String(SSAA_SAMPLE_LEVEL_MAX);
  capSSAAInput.addEventListener("input", () => {
    const level = Math.round(Number(capSSAAInput!.value));
    capSSAAInput!.value = String(level);
    capSSAAVal.textContent = capSSAAText();
  });
  capSSAAVal.textContent = capSSAAText();
}

// The animation loop stays installed so `controls.update()` runs every tick
// (TrackballControls has no damping without it — the easing state only
// advances inside update()). The expensive part, `renderPipeline.render()`, is
// gated on the dirty flag: idle ticks are a few vector ops and zero GPU work.
// stats.begin()/end() bracket only real renders, so the FPS meter honestly
// drops toward 0 at idle.
// The benchmark checkbox bypasses the flag: every tick renders, and the FPS
// meter reads the true sustained frame rate.
screen.renderer.setAnimationLoop(() => {
  controls.update();

  if (!needsRender && !benchmarkInput.checked) return;

  stats.begin();
  const aaMode = aaSelect.value as AAMode;
  screen.setAA(aaMode);
  screen.renderPipeline.render();
  stats.end();
  document.documentElement.dataset.status = "rendered";

  needsRender = false;
});
