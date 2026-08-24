import { Matrix3 } from "three";
import { uniform } from "three/tsl";

const INITIAL: number[] = [
  0.3513, -0.4908, -0.7973, -0.8171, -0.5765, -0.0051, -0.4571, 0.6533, -0.6036,
];

/**
 * Pointer-drag camera rotation with inertia.
 * Exposes a mat3 uniform consumed by the ray generator.
 */
export class CameraController {
  readonly matUniform = uniform(new Matrix3());

  private mat = new Matrix3();
  private rx = new Matrix3();
  private ry = new Matrix3();

  private dragging = false;
  private sx = 0;
  private sy = 0;
  private mx = 0;
  private my = 0;
  private dx = 0.05;
  private dy = 0.02;

  constructor(private element: HTMLElement) {
    this.mat.set(
      INITIAL[0],
      INITIAL[1],
      INITIAL[2],
      INITIAL[3],
      INITIAL[4],
      INITIAL[5],
      INITIAL[6],
      INITIAL[7],
      INITIAL[8],
    );
    this.matUniform.value.copy(this.mat);

    element.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
  }

  private toLocal(e: PointerEvent): [number, number] {
    const rect = this.element.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    return [nx, ny];
  }

  private onDown = (e: PointerEvent) => {
    this.dragging = true;
    [this.sx, this.sy] = this.toLocal(e);
    [this.mx, this.my] = [this.sx, this.sy];
    this.element.setPointerCapture?.(e.pointerId);
  };

  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    [this.mx, this.my] = this.toLocal(e);
  };

  private onUp = () => {
    this.dragging = false;
  };

  /** Advance the rotation one frame (frame-rate-based damping, like the reference). */
  tick(): void {
    if (this.dragging) {
      this.dx = 3 * (this.sx - this.mx);
      this.dy = 3 * (this.sy - this.my);
      this.sx = this.mx;
      this.sy = this.my;
    } else {
      this.dx *= 0.9;
      this.dy *= 0.9;
    }

    const cx = Math.cos(this.dx);
    const sxv = Math.sin(this.dx);
    const cy = Math.cos(this.dy);
    const syv = Math.sin(this.dy);

    // Rx(dy) and Ry(dx).
    this.rx.set(1, 0, 0, 0, cy, -syv, 0, syv, cy);
    this.ry.set(cx, 0, -sxv, 0, 1, 0, sxv, 0, cx);

    this.mat.multiply(this.rx).multiply(this.ry);
    this.matUniform.value.copy(this.mat);
  }
}
