import { Color } from "three";
import type { SurfaceSpec } from "./surface-spec";
import { NO_PHYSICAL_FEATURES, type PhysicalFeatures } from "./rt";
import {
  SurfacePhongMaterialProperties,
  SurfacePhysicalMaterialProperties,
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
  | "shininess"
  | "ior"
  | "specularColorPhys"
  | "specularIntensity"
  | "clearcoat"
  | "clearcoatRoughness"
  | "sheen"
  | "sheenRoughness"
  | "iridescence"
  | "iridescenceIOR"
  | "iridescenceThickness"
  | "retroreflectivity";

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
  ior: {
    front: "m-ior",
    back: "m-back-ior",
    link: "m-link-ior",
    frontVal: "m-ior-val",
    backVal: "m-back-ior-val",
  },
  specularColorPhys: {
    front: "m-phys-specular",
    back: "m-back-phys-specular",
    link: "m-link-phys-specular",
    frontVal: "",
    backVal: "",
  },
  specularIntensity: {
    front: "m-specular-intensity",
    back: "m-back-specular-intensity",
    link: "m-link-specular-intensity",
    frontVal: "m-specular-intensity-val",
    backVal: "m-back-specular-intensity-val",
  },
  clearcoat: {
    front: "m-clearcoat",
    back: "m-back-clearcoat",
    link: "m-link-clearcoat",
    frontVal: "m-clearcoat-val",
    backVal: "m-back-clearcoat-val",
  },
  clearcoatRoughness: {
    front: "m-clearcoat-roughness",
    back: "m-back-clearcoat-roughness",
    link: "m-link-clearcoat-roughness",
    frontVal: "m-clearcoat-roughness-val",
    backVal: "m-back-clearcoat-roughness-val",
  },
  sheen: {
    front: "m-sheen",
    back: "m-back-sheen",
    link: "m-link-sheen",
    frontVal: "",
    backVal: "",
  },
  sheenRoughness: {
    front: "m-sheen-roughness",
    back: "m-back-sheen-roughness",
    link: "m-link-sheen-roughness",
    frontVal: "m-sheen-roughness-val",
    backVal: "m-back-sheen-roughness-val",
  },
  iridescence: {
    front: "m-iridescence",
    back: "m-back-iridescence",
    link: "m-link-iridescence",
    frontVal: "m-iridescence-val",
    backVal: "m-back-iridescence-val",
  },
  iridescenceIOR: {
    front: "m-iridescence-ior",
    back: "m-back-iridescence-ior",
    link: "m-link-iridescence-ior",
    frontVal: "m-iridescence-ior-val",
    backVal: "m-back-iridescence-ior-val",
  },
  iridescenceThickness: {
    front: "m-iridescence-thickness",
    back: "m-back-iridescence-thickness",
    link: "m-link-iridescence-thickness",
    frontVal: "m-iridescence-thickness-val",
    backVal: "m-back-iridescence-thickness-val",
  },
  retroreflectivity: {
    front: "m-retroreflectivity",
    back: "m-back-retroreflectivity",
    link: "m-link-retroreflectivity",
    frontVal: "m-retroreflectivity-val",
    backVal: "m-back-retroreflectivity-val",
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
 * metalness/roughness for Standard, specularColor/shininess for Phong, and the
 * Physical values (ior, specularColor, specularIntensity) plus one group per
 * compiled-in feature (clearcoat, sheen, iridescence, retroreflection).
 * Feature groups are gated by the global PhysicalFeatures config
 * (setPhysicalFeatures — structural, but it does not rebuild the row DOM, so
 * link state survives); every visible field has a front→back link toggle.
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
  private physicalFeatures: PhysicalFeatures;
  // Recomputes field visibility + link-all UI when the physical feature set
  // changes (structural toggle); assigned at the end of wireMaterial.
  private refreshVisibility: () => void = () => {};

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
    ior: false,
    specularColorPhys: false,
    specularIntensity: false,
    clearcoat: false,
    clearcoatRoughness: false,
    sheen: false,
    sheenRoughness: false,
    iridescence: false,
    iridescenceIOR: false,
    iridescenceThickness: false,
    retroreflectivity: false,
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
    physicalFeatures?: PhysicalFeatures;
  }) {
    this.spec = opts.spec;
    this.onStructural = opts.onStructural;
    this.onValue = opts.onValue;
    this.onDelete = opts.onDelete;
    this.onActivate = opts.onActivate;
    this.physicalFeatures = opts.physicalFeatures ?? NO_PHYSICAL_FEATURES;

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

  /** Update the compiled-in physical feature set (structural) and re-gate the
   *  per-surface feature fields without rebuilding the row DOM. */
  setPhysicalFeatures(features: PhysicalFeatures): void {
    this.physicalFeatures = features;
    this.refreshVisibility();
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

  private linkButtonMap(): Partial<
    Record<MaterialFieldKey, HTMLButtonElement>
  > {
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
    const frontPhys =
      m.front instanceof SurfacePhysicalMaterialProperties ? m.front : null;
    const backPhys =
      m.back instanceof SurfacePhysicalMaterialProperties ? m.back : null;
    const physical = !!(frontPhys && backPhys);

    const active: Record<MaterialFieldKey, boolean> = {
      baseColor: true,
      alpha: true,
      metalness: !!(frontStd && backStd),
      roughness: !!(frontStd && backStd),
      specularColor: !!(frontPhong && backPhong),
      shininess: !!(frontPhong && backPhong),
      ior: physical,
      specularColorPhys: physical,
      specularIntensity: physical,
      clearcoat: physical,
      clearcoatRoughness: physical,
      sheen: physical,
      sheenRoughness: physical,
      iridescence: physical,
      iridescenceIOR: physical,
      iridescenceThickness: physical,
      retroreflectivity: physical,
    };

    // A Physical feature field is visible only while its feature is compiled
    // in; toggling a feature is structural (see setPhysicalFeatures) but does
    // not rebuild the row DOM.
    const featureOn = (key: MaterialFieldKey): boolean => {
      switch (key) {
        case "clearcoat":
        case "clearcoatRoughness":
          return this.physicalFeatures.clearcoat;
        case "sheen":
        case "sheenRoughness":
          return this.physicalFeatures.sheen;
        case "iridescence":
        case "iridescenceIOR":
        case "iridescenceThickness":
          return this.physicalFeatures.iridescence;
        case "retroreflectivity":
          return this.physicalFeatures.retroreflection;
        default:
          return true;
      }
    };
    const visible = (key: MaterialFieldKey): boolean =>
      active[key] && featureOn(key);
    // Show only the selected model's fields (and, for Physical, the enabled
    // features); every other row is hidden. Queried from `this.root`, which
    // survives the DOM move performed when the row is appended.
    const applyVisibility = (): void => {
      for (const key of Object.keys(active) as MaterialFieldKey[]) {
        const rows = this.root.querySelectorAll(`.row[data-field="${key}"]`);
        const show = visible(key) ? "" : "none";
        rows.forEach((r) => ((r as HTMLElement).style.display = show));
      }
    };
    applyVisibility();

    const hex = (c: Color): string => `#${c.getHexString()}`;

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
    if (frontPhys && backPhys) {
      const fp = frontPhys;
      const bp = backPhys;
      ops.ior = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.ior.front),
        back: this.input(frag, FIELD_DOM.ior.back),
        link: frag.querySelector(`.${FIELD_DOM.ior.link}`) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.ior.frontVal),
        backVal: this.val(frag, FIELD_DOM.ior.backVal),
        readFront: () => String(fp.ior.value),
        readBack: () => String(bp.ior.value),
        setFront: (v) => fp.setIor(Number(v)),
        setBack: (v) => bp.setIor(Number(v)),
      };
      ops.specularColorPhys = {
        kind: "color",
        front: this.input(frag, FIELD_DOM.specularColorPhys.front),
        back: this.input(frag, FIELD_DOM.specularColorPhys.back),
        link: frag.querySelector(
          `.${FIELD_DOM.specularColorPhys.link}`,
        ) as HTMLButtonElement,
        frontVal: null,
        backVal: null,
        readFront: () => hex(fp.specularColor.value),
        readBack: () => hex(bp.specularColor.value),
        setFront: (v) => fp.setSpecularColor(v),
        setBack: (v) => bp.setSpecularColor(v),
      };
      ops.specularIntensity = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.specularIntensity.front),
        back: this.input(frag, FIELD_DOM.specularIntensity.back),
        link: frag.querySelector(
          `.${FIELD_DOM.specularIntensity.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.specularIntensity.frontVal),
        backVal: this.val(frag, FIELD_DOM.specularIntensity.backVal),
        readFront: () => String(fp.specularIntensity.value),
        readBack: () => String(bp.specularIntensity.value),
        setFront: (v) => fp.setSpecularIntensity(Number(v)),
        setBack: (v) => bp.setSpecularIntensity(Number(v)),
      };
      ops.clearcoat = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.clearcoat.front),
        back: this.input(frag, FIELD_DOM.clearcoat.back),
        link: frag.querySelector(
          `.${FIELD_DOM.clearcoat.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.clearcoat.frontVal),
        backVal: this.val(frag, FIELD_DOM.clearcoat.backVal),
        readFront: () => String(fp.clearcoat.value),
        readBack: () => String(bp.clearcoat.value),
        setFront: (v) => fp.setClearcoat(Number(v)),
        setBack: (v) => bp.setClearcoat(Number(v)),
      };
      ops.clearcoatRoughness = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.clearcoatRoughness.front),
        back: this.input(frag, FIELD_DOM.clearcoatRoughness.back),
        link: frag.querySelector(
          `.${FIELD_DOM.clearcoatRoughness.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.clearcoatRoughness.frontVal),
        backVal: this.val(frag, FIELD_DOM.clearcoatRoughness.backVal),
        readFront: () => String(fp.clearcoatRoughness.value),
        readBack: () => String(bp.clearcoatRoughness.value),
        setFront: (v) => fp.setClearcoatRoughness(Number(v)),
        setBack: (v) => bp.setClearcoatRoughness(Number(v)),
      };
      ops.sheen = {
        kind: "color",
        front: this.input(frag, FIELD_DOM.sheen.front),
        back: this.input(frag, FIELD_DOM.sheen.back),
        link: frag.querySelector(
          `.${FIELD_DOM.sheen.link}`,
        ) as HTMLButtonElement,
        frontVal: null,
        backVal: null,
        readFront: () => hex(fp.sheen.value),
        readBack: () => hex(bp.sheen.value),
        setFront: (v) => fp.setSheen(v),
        setBack: (v) => bp.setSheen(v),
      };
      ops.sheenRoughness = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.sheenRoughness.front),
        back: this.input(frag, FIELD_DOM.sheenRoughness.back),
        link: frag.querySelector(
          `.${FIELD_DOM.sheenRoughness.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.sheenRoughness.frontVal),
        backVal: this.val(frag, FIELD_DOM.sheenRoughness.backVal),
        readFront: () => String(fp.sheenRoughness.value),
        readBack: () => String(bp.sheenRoughness.value),
        setFront: (v) => fp.setSheenRoughness(Number(v)),
        setBack: (v) => bp.setSheenRoughness(Number(v)),
      };
      ops.iridescence = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.iridescence.front),
        back: this.input(frag, FIELD_DOM.iridescence.back),
        link: frag.querySelector(
          `.${FIELD_DOM.iridescence.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.iridescence.frontVal),
        backVal: this.val(frag, FIELD_DOM.iridescence.backVal),
        readFront: () => String(fp.iridescence.value),
        readBack: () => String(bp.iridescence.value),
        setFront: (v) => fp.setIridescence(Number(v)),
        setBack: (v) => bp.setIridescence(Number(v)),
      };
      ops.iridescenceIOR = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.iridescenceIOR.front),
        back: this.input(frag, FIELD_DOM.iridescenceIOR.back),
        link: frag.querySelector(
          `.${FIELD_DOM.iridescenceIOR.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.iridescenceIOR.frontVal),
        backVal: this.val(frag, FIELD_DOM.iridescenceIOR.backVal),
        readFront: () => String(fp.iridescenceIOR.value),
        readBack: () => String(bp.iridescenceIOR.value),
        setFront: (v) => fp.setIridescenceIOR(Number(v)),
        setBack: (v) => bp.setIridescenceIOR(Number(v)),
      };
      ops.iridescenceThickness = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.iridescenceThickness.front),
        back: this.input(frag, FIELD_DOM.iridescenceThickness.back),
        link: frag.querySelector(
          `.${FIELD_DOM.iridescenceThickness.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.iridescenceThickness.frontVal),
        backVal: this.val(frag, FIELD_DOM.iridescenceThickness.backVal),
        readFront: () => String(fp.iridescenceThickness.value),
        readBack: () => String(bp.iridescenceThickness.value),
        setFront: (v) => fp.setIridescenceThickness(Number(v)),
        setBack: (v) => bp.setIridescenceThickness(Number(v)),
      };
      ops.retroreflectivity = {
        kind: "range",
        front: this.input(frag, FIELD_DOM.retroreflectivity.front),
        back: this.input(frag, FIELD_DOM.retroreflectivity.back),
        link: frag.querySelector(
          `.${FIELD_DOM.retroreflectivity.link}`,
        ) as HTMLButtonElement,
        frontVal: this.val(frag, FIELD_DOM.retroreflectivity.frontVal),
        backVal: this.val(frag, FIELD_DOM.retroreflectivity.backVal),
        readFront: () => String(fp.retroreflectivity.value),
        readBack: () => String(bp.retroreflectivity.value),
        setFront: (v) => fp.setRetroreflectivity(Number(v)),
        setBack: (v) => bp.setRetroreflectivity(Number(v)),
      };
    }

    const activeKeys = (): MaterialFieldKey[] =>
      (Object.keys(active) as MaterialFieldKey[]).filter(
        (k) => visible(k) && ops[k],
      );

    // Init every field's DOM from the spec's current uniform values (defaults
    // or preset), including fields hidden by a currently-disabled feature so
    // they are correct when enabled later.
    const allKeys = Object.keys(ops) as MaterialFieldKey[];
    for (const key of allKeys) {
      const op = ops[key]!;
      op.front.value = op.readFront();
      op.back.value = op.readBack();
    }
    const syncVals = (): void => {
      for (const key of allKeys) {
        const op = ops[key]!;
        if (op.frontVal)
          op.frontVal.textContent = Number(op.front.value).toFixed(2);
        if (op.backVal)
          op.backVal.textContent = Number(op.back.value).toFixed(2);
      }
    };
    syncVals();

    const linkButtons: Partial<Record<MaterialFieldKey, HTMLButtonElement>> =
      {};
    const backInputs: Partial<Record<MaterialFieldKey, HTMLInputElement>> = {};
    for (const key of allKeys) {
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
      const keys = activeKeys();
      const allOn = keys.length > 0 && keys.every((p) => this.linkState[p]);
      linkAllInput.checked = allOn;
      // While the global link is on, per-property toggles stay disabled.
      for (const p of keys) linkButtons[p]!.disabled = allOn;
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

    for (const key of allKeys)
      linkButtons[key]!.addEventListener("click", () =>
        setLink(key, !this.linkState[key]),
      );
    linkAllInput.addEventListener("change", () => {
      for (const key of activeKeys()) setLink(key, linkAllInput.checked);
    });

    for (const key of allKeys) {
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

    this.refreshVisibility = () => {
      applyVisibility();
      syncLinkAllUI();
    };
  }
}
