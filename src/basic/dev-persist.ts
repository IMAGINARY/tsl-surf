import type { BasicRendererStateV1 } from "./serialize";

/** Storage key for the dev-only basic-main state snapshot. */
export const PERSIST_KEY = "tsl-surf.basic.dev";

/** UI chrome not carried by the renderer wire state. */
export interface PersistedUi {
  /** Sidebar width in CSS pixels (the `--panel-width` custom property). */
  panelWidth?: number;
  /** Whether the sidebar was collapsed. */
  panelHidden?: boolean;
  /** Capture format id (an `ImageFormat`; validated by the caller). */
  captureFormat?: string;
  /** Capture quality in [0, 1] (lossy formats only). */
  captureQuality?: number;
  /** Capture square size in pixels. */
  captureSize?: number;
}

/**
 * The dev-only snapshot: the renderer's versioned wire document plus UI chrome.
 * Written by `basic-main.ts` right before a Vite full reload and consumed once
 * on the next boot, so a Vite reload preserves state but a manual reload
 * (Cmd+Shift+R) or a fresh tab starts clean.
 */
export interface PersistedBasic {
  renderer: BasicRendererStateV1;
  ui?: PersistedUi;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Load and remove the snapshot (one-shot): a read — valid or not — deletes the
 * key, so a later manual reload starts clean. Returns `null` when the key is
 * absent or the payload is malformed. Best-effort: storage access failures
 * (private mode, quota) yield `null` and never throw.
 */
export function loadState(
  storage: Storage,
  key: string = PERSIST_KEY,
): PersistedBasic | null {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore: parse anyway and let the value be returned.
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.renderer)) return null;
    // The renderer document is fully validated by `BasicRenderer.import`; only
    // the container shape is checked here.
    const ui = isRecord(parsed.ui) ? (parsed.ui as PersistedUi) : undefined;
    return {
      renderer: parsed.renderer as unknown as BasicRendererStateV1,
      ui,
    };
  } catch {
    return null;
  }
}

/**
 * Persist a snapshot. Best-effort: storage failures (private mode, quota) are
 * swallowed — persistence is a dev convenience, never a hard requirement.
 */
export function saveState(
  storage: Storage,
  state: PersistedBasic,
  key: string = PERSIST_KEY,
): void {
  try {
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Ignore: dev persistence is best-effort.
  }
}

/** Remove the snapshot without reading it. Best-effort; never throws. */
export function clearState(storage: Storage, key: string = PERSIST_KEY): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore.
  }
}
