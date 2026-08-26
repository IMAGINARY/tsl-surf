/** Dynamic slider panel for the free parameters found in the expression. */
export class ParameterPanel {
  private container: HTMLElement;
  private onChange: (name: string, value: number) => void;
  private values = new Map<string, number>();

  constructor(
    container: HTMLElement,
    onChange: (name: string, value: number) => void,
  ) {
    this.container = container;
    this.onChange = onChange;
  }

  getValues(): Map<string, number> {
    return this.values;
  }

  /** Preset a parameter value; takes effect on the next sync(). */
  setValue(name: string, value: number): void {
    this.values.set(name, value);
  }

  /** Rebuild sliders for `names`, preserving values of parameters that persist. */
  sync(names: string[]): void {
    const kept = new Map<string, number>();
    for (const n of names) kept.set(n, this.values.get(n) ?? defaultValue(n));
    this.values = kept;

    this.container.replaceChildren();
    for (const name of names) {
      const row = document.createElement("div");
      row.className = "row";

      const label = document.createElement("label");
      const valSpan = document.createElement("span");
      valSpan.className = "val";
      valSpan.textContent = fmt(this.values.get(name)!);
      label.textContent = `${name} = `;
      label.appendChild(valSpan);

      const input = document.createElement("input");
      input.type = "range";
      input.min = "-3";
      input.max = "3";
      input.step = "0.01";
      input.value = String(this.values.get(name));
      input.addEventListener("input", () => {
        const v = Number(input.value);
        this.values.set(name, v);
        valSpan.textContent = fmt(v);
        this.onChange(name, v);
      });

      row.appendChild(label);
      row.appendChild(input);
      this.container.appendChild(row);
    }
  }
}

function defaultValue(name: string): number {
  return name === "a" ? 1 : 0.5;
}

function fmt(v: number): string {
  return v.toFixed(2);
}
