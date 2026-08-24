import { Scene, OrthographicCamera, Mesh, PlaneGeometry, Color } from "three";
import type { Material } from "three";
import { WebGPURenderer } from "three/webgpu";

export interface ScreenRenderer {
  renderer: WebGPURenderer;
  scene: Scene;
  camera: OrthographicCamera;
  mesh: Mesh<PlaneGeometry, Material>;
  setMaterial(material: Material): void;
  resize(): void;
}

/**
 * Full-screen quad renderer. Uses WebGPU with automatic WebGL2 fallback.
 * The ray tracer runs entirely in the quad's fragment shader; the Three camera
 * only draws the quad.
 */
export async function createScreenRenderer(
  container: HTMLElement,
  initialMaterial: Material,
): Promise<ScreenRenderer> {
  const renderer = new WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(new Color(0x101014), 1);
  container.appendChild(renderer.domElement);
  await renderer.init();

  const scene = new Scene();
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const mesh = new Mesh(new PlaneGeometry(2, 2), initialMaterial);
  mesh.frustumCulled = false;
  scene.add(mesh);

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setSize(w, h, false);
  };
  resize();

  return {
    renderer,
    scene,
    camera,
    mesh,
    setMaterial(material: Material) {
      mesh.material = material;
    },
    resize,
  };
}
