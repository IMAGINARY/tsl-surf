import type { SurfaceSpec } from "./surface-spec";
import {
  SurfaceStandardMaterialProperties,
  type SurfaceMaterialProperties,
} from "./rt/material";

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
  private readonly spec: SurfaceSpec<SurfaceMaterialProperties>;
  private readonly approxRow: HTMLElement;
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
    spec: SurfaceSpec<SurfaceMaterialProperties>;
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

    // Per-row approximation degree (ticket 06): visible only while the
    // expression is non-polynomial; structural (it changes this surface's
    // build-time Nᵢ).
    const approxRow = frag.querySelector(".surf-approx") as HTMLElement;
    const approxInput = frag.querySelector(
      ".surf-approx-input",
    ) as HTMLInputElement;
    const approxVal = frag.querySelector(".surf-approx-val") as HTMLElement;
    this.approxRow = approxRow;
    approxInput.value = String(opts.spec.approxDegree);
    approxVal.textContent = String(opts.spec.approxDegree);
    approxInput.addEventListener("input", () => {
      const v = Math.min(
        16,
        Math.max(2, Math.round(Number(approxInput.value))),
      );
      approxInput.value = String(v);
      approxVal.textContent = String(v);
      if (v !== this.spec.approxDegree) {
        this.spec.approxDegree = v;
        this.onStructural();
      }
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

  /** Show/hide the per-row approximation-degree input (general rows only). */
  setApproxVisible(visible: boolean): void {
    this.approxRow.style.display = visible ? "" : "none";
  }

  /** Current per-property link state (for persistence). */
  getLinkState(): Readonly<typeof this.linkState> {
    return this.linkState;
  }

  /** Restore link state (persistence): sets each property, copying front to
   *  back where linked (backups start empty — unlink restores nothing). */
  setLinkState(
    state: Partial<Record<keyof typeof this.linkState, boolean>>,
  ): void {
    for (const prop of Object.keys(state) as (keyof typeof this.linkState)[])
      if (state[prop]) this.applyLink(prop, true);
  }

  /** Apply/restore enable checkbox from stored state. */
  setEnabled(enabled: boolean): void {
    this.enableInput.checked = enabled;
    this.spec.enabled.value = enabled;
  }

  private applyLink(prop: keyof typeof this.linkState, on: boolean): void {
    // Restore path (persistence): the stored material values are already the
    // final ones, so unlike the user-toggle setLink this only syncs state +
    // UI (no backup/copy).
    this.linkState[prop] = on;
    const backInputs = this.backInputMap();
    backInputs[prop].disabled = on;
    backInputs[prop].classList.toggle("disabled", on);
    this.linkButtonMap()[prop].setAttribute("aria-pressed", String(on));
    this.syncLinkAllExternal();
  }

  private backInputMap(): Record<
    keyof typeof this.linkState,
    HTMLInputElement
  > {
    return {
      baseColor: this.root.querySelector(".m-back-color") as HTMLInputElement,
      metalness: this.root.querySelector(
        ".m-back-metalness",
      ) as HTMLInputElement,
      roughness: this.root.querySelector(
        ".m-back-roughness",
      ) as HTMLInputElement,
      alpha: this.root.querySelector(".m-back-alpha") as HTMLInputElement,
    };
  }

  private linkButtonMap(): Record<
    keyof typeof this.linkState,
    HTMLButtonElement
  > {
    return {
      baseColor: this.root.querySelector(".m-link-base") as HTMLButtonElement,
      metalness: this.root.querySelector(
        ".m-link-metalness",
      ) as HTMLButtonElement,
      roughness: this.root.querySelector(
        ".m-link-roughness",
      ) as HTMLButtonElement,
      alpha: this.root.querySelector(".m-link-alpha") as HTMLButtonElement,
    };
  }

  private syncLinkAllExternal(): void {
    const allOn = (
      Object.keys(this.linkState) as (keyof typeof this.linkState)[]
    ).every((p) => this.linkState[p]);
    const linkAll = this.root.querySelector(".m-link-all") as HTMLInputElement;
    linkAll.checked = allOn;
    const buttons = this.linkButtonMap();
    for (const p of Object.keys(buttons) as (keyof typeof buttons)[])
      buttons[p].disabled = allOn;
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

    // Only Standard/Physical expose metalness/roughness. For every other model
    // hide those controls and skip wiring them (ticket 05 adds the per-model
    // panel); baseColor/alpha exist on all models.
    const frontStd =
      m.front instanceof SurfaceStandardMaterialProperties ? m.front : null;
    const backStd =
      m.back instanceof SurfaceStandardMaterialProperties ? m.back : null;
    if (!frontStd || !backStd) {
      for (const input of [
        metalInput,
        roughInput,
        backMetalInput,
        backRoughInput,
      ]) {
        const row = input.closest(".row") as HTMLElement | null;
        if (row) row.style.display = "none";
      }
    }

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
    colorInput.value = hex(m.front.baseColor.value);
    backColorInput.value = hex(m.back.baseColor.value);
    alphaInput.value = String(m.front.alpha.value);
    metalInput.value = String(frontStd?.metalness.value ?? 0);
    roughInput.value = String(frontStd?.roughness.value ?? 0.22);
    backAlphaInput.value = String(m.back.alpha.value);
    backMetalInput.value = String(backStd?.metalness.value ?? 0);
    backRoughInput.value = String(backStd?.roughness.value ?? 0.22);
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
          m.back.setBaseColor(colorInput.value);
          backColorInput.value = colorInput.value;
          break;
        case "metalness": {
          const v = Number(metalInput.value);
          if (backStd) backStd.setMetalness(v);
          backMetalInput.value = String(v);
          break;
        }
        case "roughness": {
          const v = Number(roughInput.value);
          if (backStd) backStd.setRoughness(v);
          backRoughInput.value = String(v);
          break;
        }
        case "alpha": {
          const v = Number(alphaInput.value);
          m.back.setAlpha(v);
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
              m.back.setBaseColor(backup as string);
              backColorInput.value = backup as string;
              break;
            case "metalness":
              backStd?.setMetalness(backup as number);
              backMetalInput.value = String(backup as number);
              break;
            case "roughness":
              backStd?.setRoughness(backup as number);
              backRoughInput.value = String(backup as number);
              break;
            case "alpha":
              m.back.setAlpha(backup as number);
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
      m.front.setAlpha(Number(alphaInput.value));
      if (this.linkState.alpha) copyFrontToBack("alpha");
      syncVals();
      this.onValue();
    });
    backAlphaInput.addEventListener("input", () => {
      m.back.setAlpha(Number(backAlphaInput.value));
      syncVals();
      this.onValue();
    });
    colorInput.addEventListener("input", () => {
      m.front.setBaseColor(colorInput.value);
      if (this.linkState.baseColor) copyFrontToBack("baseColor");
      this.onValue();
    });
    if (frontStd) {
      const std = frontStd;
      metalInput.addEventListener("input", () => {
        std.setMetalness(Number(metalInput.value));
        if (this.linkState.metalness) copyFrontToBack("metalness");
        syncVals();
        this.onValue();
      });
      roughInput.addEventListener("input", () => {
        std.setRoughness(Number(roughInput.value));
        if (this.linkState.roughness) copyFrontToBack("roughness");
        syncVals();
        this.onValue();
      });
    }
    backColorInput.addEventListener("input", () => {
      m.back.setBaseColor(backColorInput.value);
      this.onValue();
    });
    if (backStd) {
      const std = backStd;
      backMetalInput.addEventListener("input", () => {
        std.setMetalness(Number(backMetalInput.value));
        syncVals();
        this.onValue();
      });
      backRoughInput.addEventListener("input", () => {
        std.setRoughness(Number(backRoughInput.value));
        syncVals();
        this.onValue();
      });
    }
  }
}
