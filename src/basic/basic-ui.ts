import { BasicRenderer, type BasicRendererOptions } from "./basic-renderer";

/**
 * DOM wrapper around a {@link BasicRenderer}: owns a `div` that contains the
 * renderer's canvas and keeps it sized to the div via a `ResizeObserver`.
 *
 * The div is created detached; append {@link domElement} wherever it should
 * live. The renderer is reachable read-only via {@link renderer}.
 */
export class BasicUI {
  readonly #domElement: HTMLDivElement;
  readonly #renderer: BasicRenderer;
  readonly #observer: ResizeObserver;
  #disposed = false;

  private constructor(domElement: HTMLDivElement, renderer: BasicRenderer) {
    this.#domElement = domElement;
    this.#renderer = renderer;
    this.#observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) this.#renderer.setSize(rect.width, rect.height);
    });
    this.#observer.observe(domElement);
  }

  /** Create the wrapper and the renderer it owns. */
  static async create(
    options: Partial<BasicRendererOptions> = {},
  ): Promise<BasicUI> {
    const domElement = document.createElement("div");
    domElement.style.position = "relative";
    domElement.style.width = "100%";
    domElement.style.height = "100%";
    domElement.style.overflow = "hidden";
    const renderer = await BasicRenderer.create(domElement, options);
    return new BasicUI(domElement, renderer);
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
