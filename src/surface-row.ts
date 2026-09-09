import type { SurfaceSpec } from "./surface-spec";

/**
 * One row of the surface list: expression input + enable checkbox +
 * collapsible front/back material block with per-property link toggles.
 * Owns its DOM; binds to a SurfaceSpec.
 *
 * Granularity contract (AGENTS.md): expression edits fire `onStructural`
 * (rebuild); enable + all material edits mutate the spec's persistent
 * uniforms and fire `onValue` (render only, no recompile).
 */
export class SurfaceRow {
  readonly root: HTMLElement;
  private readonly exprInput: HTMLInputElement;
  private readonly enableInput: HTMLInputElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly spec: SurfaceSpec;
  private readonly onStructural: () => void;
  private readonly onValue: () => void;
  private readonly onDelete: () => void;
  private readonly onActivate: () => void;

  // Per-property link state: when ON, back uniform copies front value and
  // the back input is disabled. Toggling ON saves the current back value;
  // toggling OFF restores the backup. Per-row state (not persisted yet —
  // ticket 05 lands versioned storage).
  private readonly linkState = {
    baseColor: false,
    metalness: false,
    roughness: false,
    alpha: false,
  };
  private readonly linkBackup: Partial<{
    baseColor: string;
    metalness: number;
    roughness: number;
    alpha: number;
  }> = {};

  constructor(opts: {
    spec: SurfaceSpec;
    index: number;
    template: HTMLTemplateElement;
    onStructural: () => void;
    onValue: () => void;
    onDelete: () => void;
    onActivate: () => void;
  }) {
    this.spec = opts.spec;
    this.onStructural = opts.onStructural;
    this.onValue = opts.onValue;
    this.onDelete = opts.onDelete;
    this.onActivate = opts.onActivate;

    const frag = opts.template.content.cloneNode(true) as DocumentFragment;
    this.root = frag.querySelector(".surface-row") as HTMLElement;
    this.exprInput = frag.querySelector(".surf-expr") as HTMLInputElement;
    this.enableInput = frag.querySelector(".surf-enable") as HTMLInputElement;
    this.deleteBtn = frag.querySelector(".surf-delete") as HTMLButtonElement;

    this.exprInput.value = opts.spec.expression;
    this.exprInput.addEventListener("change", () => {
      this.spec.expression = this.exprInput.value;
      this.onStructural();
    });
    // Clicking anywhere in the row header makes this row the active surface
    // (preset target, reference-sphere material source).
    this.exprInput.addEventListener("focus", () => this.onActivate());

    this.enableInput.checked = true;
    this.enableInput.addEventListener("change", () => {
      this.spec.enabled.value = this.enableInput.checked;
      this.onValue();
    });

    this.deleteBtn.addEventListener("click", () => this.onDelete());

    this.wireMaterial(frag);
    this.setIndex(opts.index);
  }

  setIndex(index: number): void {
    (this.root.querySelector(".surf-title") as HTMLElement).textContent =
      `surface ${index + 1}`;
  }

  /** Highlight this row as the active surface. */
  setActive(active: boolean): void {
    this.root.classList.toggle("active", active);
  }

  /** Write a preset expression into this row. */
  setExpression(expr: string): void {
    this.exprInput.value = expr;
    this.spec.expression = expr;
  }

  /** Update the per-row degree display (called by rebuild). */
  setDegree(text: string): void {
    (this.root.querySelector(".surf-degree") as HTMLElement).textContent = text;
  }

  private input(frag: DocumentFragment, cls: string): HTMLInputElement {
    return frag.querySelector(`.${cls}`) as HTMLInputElement;
  }
  private val(frag: DocumentFragment, cls: string): HTMLElement {
    return frag.querySelector(`.${cls}`) as HTMLElement;
  }

  private wireMaterial(frag: DocumentFragment): void {
    const m = this.spec.material;
    const colorInput = this.input(frag, "m-color");
    const alphaInput = this.input(frag, "m-alpha");
    const metalInput = this.input(frag, "m-metalness");
    const roughInput = this.input(frag, "m-roughness");
    const backColorInput = this.input(frag, "m-back-color");
    const backAlphaInput = this.input(frag, "m-back-alpha");
    const backMetalInput = this.input(frag, "m-back-metalness");
    const backRoughInput = this.input(frag, "m-back-roughness");
    const alphaVal = this.val(frag, "m-alpha-val");
    const metalVal = this.val(frag, "m-metalness-val");
    const roughVal = this.val(frag, "m-roughness-val");
    const backAlphaVal = this.val(frag, "m-back-alpha-val");
    const backMetalVal = this.val(frag, "m-back-metalness-val");
    const backRoughVal = this.val(frag, "m-back-roughness-val");
    const linkAllInput = this.input(frag, "m-link-all");
    const linkButtons = {
      baseColor: frag.querySelector(".m-link-base") as HTMLButtonElement,
      metalness: frag.querySelector(".m-link-metalness") as HTMLButtonElement,
      roughness: frag.querySelector(".m-link-roughness") as HTMLButtonElement,
      alpha: frag.querySelector(".m-link-alpha") as HTMLButtonElement,
    } as const;
    const backInputs = {
      baseColor: backColorInput,
      metalness: backMetalInput,
      roughness: backRoughInput,
      alpha: backAlphaInput,
    } as const;

    // Init DOM from the spec's current uniform values (defaults or preset).
    const hex = (c: { r: number; g: number; b: number }) =>
      "#" +
      [c.r, c.g, c.b]
        .map((v) =>
          Math.round(Math.min(1, Math.max(0, v)) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    colorInput.value = hex(m.baseColor.value);
    backColorInput.value = hex(m.backBaseColor.value);
    alphaInput.value = String(m.alpha.value);
    metalInput.value = String(m.metalness.value);
    roughInput.value = String(m.roughness.value);
    backAlphaInput.value = String(m.backAlpha.value);
    backMetalInput.value = String(m.backMetalness.value);
    backRoughInput.value = String(m.backRoughness.value);
    const syncVals = () => {
      alphaVal.textContent = Number(alphaInput.value).toFixed(2);
      metalVal.textContent = Number(metalInput.value).toFixed(2);
      roughVal.textContent = Number(roughInput.value).toFixed(2);
      backAlphaVal.textContent = Number(backAlphaInput.value).toFixed(2);
      backMetalVal.textContent = Number(backMetalInput.value).toFixed(2);
      backRoughVal.textContent = Number(backRoughInput.value).toFixed(2);
    };
    syncVals();

    const copyFrontToBack = (prop: keyof typeof this.linkState): void => {
      switch (prop) {
        case "baseColor":
          m.setBackBaseColor(colorInput.value);
          backColorInput.value = colorInput.value;
          break;
        case "metalness": {
          const v = Number(metalInput.value);
          m.setBackMetalness(v);
          backMetalInput.value = String(v);
          break;
        }
        case "roughness": {
          const v = Number(roughInput.value);
          m.setBackRoughness(v);
          backRoughInput.value = String(v);
          break;
        }
        case "alpha": {
          const v = Number(alphaInput.value);
          m.setBackAlpha(v);
          backAlphaInput.value = String(v);
          break;
        }
      }
      syncVals();
    };

    const applyLinkUI = (prop: keyof typeof this.linkState): void => {
      const on = this.linkState[prop];
      linkButtons[prop].setAttribute("aria-pressed", String(on));
      backInputs[prop].disabled = on;
      backInputs[prop].classList.toggle("disabled", on);
    };

    const syncLinkAllUI = (): void => {
      const allOn = (
        Object.keys(this.linkState) as (keyof typeof this.linkState)[]
      ).every((p) => this.linkState[p]);
      linkAllInput.checked = allOn;
      // While the global link is on, per-property toggles stay disabled.
      for (const p of Object.keys(
        this.linkState,
      ) as (keyof typeof this.linkState)[])
        linkButtons[p].disabled = allOn;
    };

    const setLink = (prop: keyof typeof this.linkState, on: boolean): void => {
      if (this.linkState[prop] === on) return;
      if (on) {
        switch (prop) {
          case "baseColor":
            this.linkBackup.baseColor = backColorInput.value;
            break;
          case "metalness":
            this.linkBackup.metalness = Number(backMetalInput.value);
            break;
          case "roughness":
            this.linkBackup.roughness = Number(backRoughInput.value);
            break;
          case "alpha":
            this.linkBackup.alpha = Number(backAlphaInput.value);
            break;
        }
        copyFrontToBack(prop);
      } else {
        const backup = this.linkBackup[prop];
        if (backup !== undefined) {
          switch (prop) {
            case "baseColor":
              m.setBackBaseColor(backup as string);
              backColorInput.value = backup as string;
              break;
            case "metalness":
              m.setBackMetalness(backup as number);
              backMetalInput.value = String(backup as number);
              break;
            case "roughness":
              m.setBackRoughness(backup as number);
              backRoughInput.value = String(backup as number);
              break;
            case "alpha":
              m.setBackAlpha(backup as number);
              backAlphaInput.value = String(backup as number);
              break;
          }
          delete this.linkBackup[prop];
        }
      }
      this.linkState[prop] = on;
      applyLinkUI(prop);
      syncLinkAllUI();
      this.onValue();
    };

    for (const prop of Object.keys(linkButtons) as (keyof typeof linkButtons)[])
      linkButtons[prop].addEventListener("click", () =>
        setLink(prop, !this.linkState[prop]),
      );
    linkAllInput.addEventListener("change", () => {
      for (const prop of Object.keys(
        this.linkState,
      ) as (keyof typeof this.linkState)[])
        setLink(prop, linkAllInput.checked);
    });

    alphaInput.addEventListener("input", () => {
      m.setAlpha(Number(alphaInput.value));
      if (this.linkState.alpha) copyFrontToBack("alpha");
      syncVals();
      this.onValue();
    });
    backAlphaInput.addEventListener("input", () => {
      m.setBackAlpha(Number(backAlphaInput.value));
      syncVals();
      this.onValue();
    });
    colorInput.addEventListener("input", () => {
      m.setBaseColor(colorInput.value);
      if (this.linkState.baseColor) copyFrontToBack("baseColor");
      this.onValue();
    });
    metalInput.addEventListener("input", () => {
      m.setMetalness(Number(metalInput.value));
      if (this.linkState.metalness) copyFrontToBack("metalness");
      syncVals();
      this.onValue();
    });
    roughInput.addEventListener("input", () => {
      m.setRoughness(Number(roughInput.value));
      if (this.linkState.roughness) copyFrontToBack("roughness");
      syncVals();
      this.onValue();
    });
    backColorInput.addEventListener("input", () => {
      m.setBackBaseColor(backColorInput.value);
      this.onValue();
    });
    backMetalInput.addEventListener("input", () => {
      m.setBackMetalness(Number(backMetalInput.value));
      syncVals();
      this.onValue();
    });
    backRoughInput.addEventListener("input", () => {
      m.setBackRoughness(Number(backRoughInput.value));
      syncVals();
      this.onValue();
    });
  }
}
