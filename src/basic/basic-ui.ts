import { BasicRenderer, type BasicRendererOptions } from "./basic-renderer";

/**
 * DOM wrapper around a {@link BasicRenderer}: owns a `div` that contains the
 * renderer's canvas and keeps it sized to the div via a `ResizeObserver`.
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

  protected constructor(deps: BasicUIDeps) {
    const { domElement, renderer } = deps;
    this.#domElement = domElement;
    this.#renderer = renderer;
    this.#observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) this.#renderer.setSize(rect.width, rect.height);
    });
    this.#observer.observe(domElement);
  }

  /**
   * Create and await the wrapper div and the renderer it owns. Override to
   * add setup before the wrapper is constructed.
   */
  protected static async prepareBasicUIDeps(
    options: Partial<BasicRendererOptions> = {},
  ): Promise<{ deps: BasicUIDeps }> {
    const domElement = document.createElement("div");
    domElement.style.position = "relative";
    domElement.style.width = "100%";
    domElement.style.height = "100%";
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
    this.#renderer.dispose();
  }
}
