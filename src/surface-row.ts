import type { SurfaceSpec } from "./surface-spec";
import {
  SurfacePhongMaterialProperties,
  SurfaceStandardMaterialProperties,
  type SurfaceMaterialProperties,
} from "./rt/material";

/** One property of a material side that can be shown/edited/linked. */
type MaterialFieldKey =
  | "baseColor"
  | "alpha"
  | "metalness"
  | "roughness"
  | "specularColor"
  | "shininess";

/** DOM class names for a field's front/back inputs, link button and labels. */
interface FieldDom {
  front: string;
  back: string;
  link: string;
  frontVal: string;
  backVal: string;
}

const FIELD_DOM: Record<MaterialFieldKey, FieldDom> = {
  baseColor: {
    front: "m-color",
    back: "m-back-color",
    link: "m-link-base",
    frontVal: "",
    backVal: "",
  },
  alpha: {
    front: "m-alpha",
    back: "m-back-alpha",
    link: "m-link-alpha",
    frontVal: "m-alpha-val",
    backVal: "m-back-alpha-val",
  },
  metalness: {
    front: "m-metalness",
    back: "m-back-metalness",
    link: "m-link-metalness",
    frontVal: "m-metalness-val",
    backVal: "m-back-metalness-val",
  },
  roughness: {
    front: "m-roughness",
    back: "m-back-roughness",
    link: "m-link-roughness",
    frontVal: "m-roughness-val",
    backVal: "m-back-roughness-val",
  },
  specularColor: {
    front: "m-specular",
    back: "m-back-specular",
    link: "m-link-specular",
    frontVal: "",
    backVal: "",
  },
  shininess: {
    front: "m-shininess",
    back: "m-back-shininess",
    link: "m-link-shininess",
    frontVal: "m-shininess-val",
    backVal: "m-back-shininess-val",
  },
};

/** Wire a field's DOM inputs to its front/back material setters. */
interface FieldOps {
  /** `color` inputs carry a `#rrggbb` string; `range` inputs a numeric string. */
  kind: "color" | "range";
  front: HTMLInputElement;
  back: HTMLInputElement;
  link: HTMLButtonElement;
  frontVal: HTMLElement | null;
  backVal: HTMLElement | null;
  /** Current front uniform value as a DOM string. */
  readFront(): string;
  /** Current back uniform value as a DOM string. */
  readBack(): string;
  setFront(value: string): void;
  setBack(value: string): void;
}

/**
 * One row of the surface list: expression input + enable checkbox +
 * collapsible front/back material block with per-property link toggles.
 * Owns its DOM; binds to a SurfaceSpec.
 *
 * Granularity contract (AGENTS.md): expression edits fire `onStructural`
 * (rebuild); enable + all material edits mutate the spec's persistent
 * uniforms and fire `onValue` (render only, no recompile).
 *
 * The material panel is per-model (ticket 05): the fields shown follow the
 * selected lighting model's property class — baseColor/alpha for every model,
 * metalness/roughness for Standard/Physical, specularColor/shininess for Phong.
 * Every visible field has a front→back link toggle.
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
  // toggling OFF restores the backup. Per-row session state.
  private readonly linkState: Record<MaterialFieldKey, boolean> = {
    baseColor: false,
    alpha: false,
    metalness: false,
    roughness: false,
    specularColor: false,
    shininess: false,
  };
  private readonly linkBackup: Partial<Record<MaterialFieldKey, string>> = {};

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
  getLinkState(): Readonly<Record<MaterialFieldKey, boolean>> {
    return this.linkState;
  }

  /** Restore link state (persistence): sets each property, copying front to
   *  back where linked (backups start empty — unlink restores nothing). */
  setLinkState(state: Partial<Record<MaterialFieldKey, boolean>>): void {
    for (const prop of Object.keys(state) as MaterialFieldKey[])
      if (state[prop]) this.applyLink(prop, true);
  }

  /** Apply/restore enable checkbox from stored state. */
  setEnabled(enabled: boolean): void {
    this.enableInput.checked = enabled;
    this.spec.enabled.value = enabled;
  }

  private applyLink(prop: MaterialFieldKey, on: boolean): void {
    // Restore path (persistence): the stored material values are already the
    // final ones, so unlike the user-toggle setLink this only syncs state +
    // UI (no backup/copy).
    this.linkState[prop] = on;
    const backInputs = this.backInputMap();
    const buttons = this.linkButtonMap();
    const bi = backInputs[prop];
    const btn = buttons[prop];
    if (bi) {
      bi.disabled = on;
      bi.classList.toggle("disabled", on);
    }
    if (btn) btn.setAttribute("aria-pressed", String(on));
    this.syncLinkAllExternal();
  }

  private backInputMap(): Partial<Record<MaterialFieldKey, HTMLInputElement>> {
    const map: Partial<Record<MaterialFieldKey, HTMLInputElement>> = {};
    for (const key of Object.keys(FIELD_DOM) as MaterialFieldKey[]) {
      const el = this.root.querySelector(
        `.${FIELD_DOM[key].back}`,
      ) as HTMLInputElement | null;
      if (el) map[key] = el;
    }
    return map;
  }

  private linkButtonMap(): Partial<Record<MaterialFieldKey, HTMLButtonElement>> {
    const map: Partial<Record<MaterialFieldKey, HTMLButtonElement>> = {};
    for (const key of Object.keys(FIELD_DOM) as MaterialFieldKey[]) {
      const el = this.root.querySelector(
        `.${FIELD_DOM[key].link}`,
      ) as HTMLButtonElement | null;
      if (el) map[key] = el;
    }
    return map;
  }

  private syncLinkAllExternal(): void {
    const buttons = this.linkButtonMap();
    const keys = Object.keys(buttons) as MaterialFieldKey[];
    const allOn = keys.length > 0 && keys.every((p) => this.linkState[p]);
    const linkAll = this.root.querySelector(".m-link-all") as HTMLInputElement;
    linkAll.checked = allOn;
    for (const p of keys) buttons[p]!.disabled = allOn;
  }

  private input(frag: DocumentFragment, cls: string): HTMLInputElement {
    return frag.querySelector(`.${cls}`) as HTMLInputElement;
  }
  private val(frag: DocumentFragment, cls: string): HTMLElement | null {
    return cls ? (frag.querySelector(`.${cls}`) as HTMLElement | null) : null;
  }

  /**
   * Wire the model's fields. The selected model is inferred from the spec's
   * material class: metalness/roughness come from the Standard base (Physical
   * extends it), specular/shininess from Phong. Fields the model lacks are
   * hidden (the template carries every field's DOM).
   */
  private wireMaterial(frag: DocumentFragment): void {
    const m = this.spec.material;
    const frontStd =
      m.front instanceof SurfaceStandardMaterialProperties ? m.front : null;
    const backStd =
      m.back instanceof SurfaceStandardMaterialProperties ? m.back : null;
    const frontPhong =
      m.front instanceof SurfacePhongMaterialProperties ? m.front : null;
    const backPhong =
      m.back instanceof SurfacePhongMaterialProperties ? m.back : null;

    const active: Record<MaterialFieldKey, boolean> = {
      baseColor: true,
      alpha: true,
      metalness: !!(frontStd && backStd),
      roughness: !!(frontStd && backStd),
      specularColor: !!(frontPhong && backPhong),
      shininess: !!(frontPhong && backPhong),
    };

    // Show only the selected model's fields; unrelated rows are hidden.
    for (const key of Object.keys(active) as MaterialFieldKey[]) {
      if (active[key]) continue;
      const rows = frag.querySelectorAll(`.row[data-field="${key}"]`);
      rows.forEach((r) => ((r as HTMLElement).style.display = "none"));
    }

    const hex = (c: { r: number; g: number; b: number }): string =>
      "#" +
      [c.r, c.g, c.b]
        .map((v) =>
          Math.round(Math.min(1, Math.max(0, v)) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");

    const ops: Partial<Record<MaterialFieldKey, FieldOps>> = {};

    ops.baseColor = {
      kind: "color",
      front: this.input(frag, FIELD_DOM.baseColor.front),
      back: this.input(frag, FIELD_DOM.baseColor.back),
      link: frag.querySelector(
        `.${FIELD_DOM.baseColor.link}`,
      ) as HTMLButtonElement,
      frontVal: null,
      backVal: null,
      readFront: () => hex(m.front.baseColor.value),
      readBack: () => hex(m.back.baseColor.value),
      setFront: (v) => m.front.setBaseColor(v),
      setBack: (v) => m.back.setBaseColor(v),
    };
    ops.alpha = {
      kind: "range",
      front: this.input(frag, FIELD_DOM.alpha.front),
      back: this.input(frag, FIELD_DOM.alpha.back),
      link: frag.querySelector(`.${FIELD_DOM.alpha.link}`) as HTMLButtonElement,
      frontVal: this.val(frag, FIELD_DOM.alpha.frontVal),
      backVal: this.val(frag, FIELD_DOM.alpha.backVal),
      readFront: () => String(m.front.alpha.value),
      readBack: () => String(m.back.alpha.value),
      setFront: (v) => m.front.setAlpha(Number(v)),
      setBack: (v) => m.back.setAlpha(Number(v)),
    };
    if (frontStd && backStd) {
      const fs = frontStd;
      const bs = backStd;
      ops.metalness = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.metalness.front),
        back: this.input(frag, FIELD_DOM.metalness.back),
        link: frag.querySelector(
          `.${FIELD_DOM.metalness.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.metalness.frontVal),
        backVal: this.val(frag, FIELD_DOM.metalness.backVal),
        readFront: () => String(fs.metalness.value),
        readBack: () => String(bs.metalness.value),
        setFront: (v) => fs.setMetalness(Number(v)),
        setBack: (v) => bs.setMetalness(Number(v)),
      };
      ops.roughness = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.roughness.front),
        back: this.input(frag, FIELD_DOM.roughness.back),
        link: frag.querySelector(
          `.${FIELD_DOM.roughness.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.roughness.frontVal),
        backVal: this.val(frag, FIELD_DOM.roughness.backVal),
        readFront: () => String(fs.roughness.value),
        readBack: () => String(bs.roughness.value),
        setFront: (v) => fs.setRoughness(Number(v)),
        setBack: (v) => bs.setRoughness(Number(v)),
      };
    }
    if (frontPhong && backPhong) {
      const fp = frontPhong;
      const bp = backPhong;
      ops.specularColor = {
        kind: "color",
        front: this.input(frag, FIELD_DOM.specularColor.front),
        back: this.input(frag, FIELD_DOM.specularColor.back),
        link: frag.querySelector(
          `.${FIELD_DOM.specularColor.link}`,
        ) as HTMLButtonElement,
        frontVal: null,
        backVal: null,
        readFront: () => hex(fp.specularColor.value),
        readBack: () => hex(bp.specularColor.value),
        setFront: (v) => fp.setSpecularColor(v),
        setBack: (v) => bp.setSpecularColor(v),
      };
      ops.shininess = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.shininess.front),
        back: this.input(frag, FIELD_DOM.shininess.back),
        link: frag.querySelector(
          `.${FIELD_DOM.shininess.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.shininess.frontVal),
        backVal: this.val(frag, FIELD_DOM.shininess.backVal),
        readFront: () => String(fp.shininess.value),
        readBack: () => String(bp.shininess.value),
        setFront: (v) => fp.setShininess(Number(v)),
        setBack: (v) => bp.setShininess(Number(v)),
      };
    }

    const activeKeys = (Object.keys(active) as MaterialFieldKey[]).filter(
      (k) => active[k] && ops[k],
    );

    // Init DOM from the spec's current uniform values (defaults or preset).
    for (const key of activeKeys) {
      const op = ops[key]!;
      op.front.value = op.readFront();
      op.back.value = op.readBack();
    }
    const syncVals = (): void => {
      for (const key of activeKeys) {
        const op = ops[key]!;
        if (op.frontVal) op.frontVal.textContent = Number(op.front.value).toFixed(2);
        if (op.backVal) op.backVal.textContent = Number(op.back.value).toFixed(2);
      }
    };
    syncVals();

    const linkButtons: Partial<Record<MaterialFieldKey, HTMLButtonElement>> = {};
    const backInputs: Partial<Record<MaterialFieldKey, HTMLInputElement>> = {};
    for (const key of activeKeys) {
      linkButtons[key] = ops[key]!.link;
      backInputs[key] = ops[key]!.back;
    }

    const copyFrontToBack = (key: MaterialFieldKey): void => {
      const op = ops[key]!;
      op.back.value = op.front.value;
      op.setBack(op.front.value);
    };

    const applyLinkUI = (key: MaterialFieldKey): void => {
      const on = this.linkState[key];
      const btn = linkButtons[key];
      const bi = backInputs[key];
      if (btn) btn.setAttribute("aria-pressed", String(on));
      if (bi) {
        bi.disabled = on;
        bi.classList.toggle("disabled", on);
      }
    };

    const linkAllInput = this.input(frag, "m-link-all");
    const syncLinkAllUI = (): void => {
      const allOn =
        activeKeys.length > 0 && activeKeys.every((p) => this.linkState[p]);
      linkAllInput.checked = allOn;
      // While the global link is on, per-property toggles stay disabled.
      for (const p of activeKeys) linkButtons[p]!.disabled = allOn;
    };

    const setLink = (key: MaterialFieldKey, on: boolean): void => {
      if (this.linkState[key] === on) return;
      if (on) {
        this.linkBackup[key] = ops[key]!.back.value;
        copyFrontToBack(key);
      } else {
        const backup = this.linkBackup[key];
        if (backup !== undefined) {
          ops[key]!.back.value = backup;
          ops[key]!.setBack(backup);
          delete this.linkBackup[key];
        }
      }
      this.linkState[key] = on;
      applyLinkUI(key);
      syncLinkAllUI();
      syncVals();
      this.onValue();
    };

    for (const key of activeKeys)
      linkButtons[key]!.addEventListener("click", () =>
        setLink(key, !this.linkState[key]),
      );
    linkAllInput.addEventListener("change", () => {
      for (const key of activeKeys) setLink(key, linkAllInput.checked);
    });

    for (const key of activeKeys) {
      const op = ops[key]!;
      op.front.addEventListener("input", () => {
        op.setFront(op.front.value);
        if (this.linkState[key]) copyFrontToBack(key);
        syncVals();
        this.onValue();
      });
      op.back.addEventListener("input", () => {
        op.setBack(op.back.value);
        syncVals();
        this.onValue();
      });
    }
  }
}