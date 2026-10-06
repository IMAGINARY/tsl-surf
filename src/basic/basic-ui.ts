import { BasicRenderer, type BasicRendererOptions } from "./basic-renderer";

/**
 * DOM wrapper around a {@link BasicRenderer}: owns a `div` that contains the
 * renderer's canvas and keeps it sized to the div via a `ResizeObserver`.
 *
 * The div is absolutely positioned (`inset: 0`), so the element it is appended
 * to must establish a positioning context (`position: relative` and friends).
 * `margin` on the div spaces it within that context; `padding` insets the
 * rendered surface — the canvas still fills the whole div regardless of
 * padding. Both are read from the computed style every frame, so CSS
 * transitions/animations of the padding are reflected live.
 *
 * The div is created detached; append {@link domElement} wherever it should
 * live. The renderer is reachable read-only via {@link renderer}.
 */
interface BasicUIDeps {
  domElement: HTMLDivElement;
  renderer: BasicRenderer;
}

export class BasicUI {
  readonly #domElement: HTMLDivElement;
  readonly #renderer: BasicRenderer;
  readonly #observer: ResizeObserver;
  #disposed = false;
  #positioningChecked = false;

  protected constructor(deps: BasicUIDeps) {
    const { domElement, renderer } = deps;
    this.#domElement = domElement;
    this.#renderer = renderer;
    this.#observer = new ResizeObserver(() => {
      // Size from the padding box (clientWidth/Height) so the inset-0 canvas
      // matches it even when the div has padding; contentRect would exclude
      // padding. Re-sample padding first so the first frame is already inset.
      this.#syncPadding();
      renderer.setSize(domElement.clientWidth, domElement.clientHeight);
      this.#checkPositioning();
    });
    this.#observer.observe(domElement);
    renderer.on("tick", this.#syncPadding);
  }

  /**
   * Push the div's computed padding (CSS pixels) into the renderer as the
   * surface inset. Runs every tick, so padding set/changed via CSS — including
   * transitions — is reflected without a resize. Cheap: `setPadding` no-ops
   * when the values are unchanged.
   */
  #syncPadding = (): void => {
    const style = getComputedStyle(this.#domElement);
    this.#renderer.setPadding(
      parseFloat(style.paddingLeft) || 0,
      parseFloat(style.paddingRight) || 0,
      parseFloat(style.paddingTop) || 0,
      parseFloat(style.paddingBottom) || 0,
    );
  };

  /**
   * Warn once if the wrapper's parent has no positioning context: an
   * absolutely positioned element with a static parent fills the initial
   * containing block (the viewport), not the parent. Runs on the first
   * ResizeObserver callback, i.e. once the element is appended and laid out.
   */
  #checkPositioning(): void {
    if (this.#positioningChecked) return;
    this.#positioningChecked = true;
    const parent = this.#domElement.parentElement;
    if (
      parent &&
      parent !== document.body &&
      parent !== document.documentElement &&
      getComputedStyle(parent).position === "static"
    )
      console.warn(
        "BasicUI: domElement is absolutely positioned but its parent is not " +
          "a positioning context, so it fills the viewport instead of the " +
          "parent. Set `position: relative` on the parent.",
      );
  }

  /**
   * Create and await the wrapper div and the renderer it owns. Override to
   * add setup before the wrapper is constructed.
   */
  protected static async prepareBasicUIDeps(
    options: Partial<BasicRendererOptions> = {},
  ): Promise<{ deps: BasicUIDeps }> {
    const domElement = document.createElement("div");
    domElement.style.position = "absolute";
    domElement.style.inset = "0";
    domElement.style.boxSizing = "border-box";
    domElement.style.overflow = "hidden";
    const renderer = await BasicRenderer.createBasicRenderer(
      domElement,
      options,
    );
    const deps: BasicUIDeps = { domElement, renderer };
    return { deps };
  }

  static async createBasicUI(
    ...args: Parameters<(typeof BasicUI)["prepareBasicUIDeps"]>
  ): Promise<BasicUI> {
    const { deps } = await this.prepareBasicUIDeps(...args);
    return new BasicUI(deps);
  }

  /** The wrapping div (read-only; append it to your layout). */
  get domElement(): HTMLDivElement {
    return this.#domElement;
  }

  /** The renderer this UI owns (read-only). */
  get renderer(): BasicRenderer {
    return this.#renderer;
  }

  /** Stop observing and release the renderer. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#observer.disconnect();
    this.#renderer.off("tick", this.#syncPadding);
    this.#renderer.dispose();
  }
}
