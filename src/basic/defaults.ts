import type { Quaternion4, RGBA } from "./types";

/**
 * Initial scene state, taken from the jsurf example `record_cayleycubic`
 * (IMAGINARY/jsurf, examples/record_cayleycubic.jsurf), adapted to the
 * current physically-based material implementation.
 *
 * The jsurf file stores a diffuse/specular/shininess material model and an
 * orthographic camera; here the surface colors map to front/back albedos, the
 * three enabled directional lights map to the world-space rig consumed by the
 * stock lighting pipeline, and the object rotation matrix is exposed as a
 * quaternion ({@link DEFAULT_ROTATION}).
 */

/** Cayley cubic nodal surface (jsurf `surface_equation`). */
export const DEFAULT_EQUATION =
  "(b-0.5)*(x+y+z-1)^2+(a-0.5)*(x+y+z+3)^2+x^3+y^3+z^3+1-0.25*(x+y+z+1)^3";

/** jsurf `surface_parameter_a` / `surface_parameter_b`. */
export const DEFAULT_PARAMETERS: Record<string, number> = { a: 0.5, b: 0.5 };

/** jsurf `front_material_color` (linear floats). */
export const DEFAULT_FRONT_COLOR: RGBA = [0.7058824, 0.47843137, 0.45882353, 1];

/** jsurf `back_material_color` (linear floats). */
export const DEFAULT_BACK_COLOR: RGBA = [0.8392157, 0.06666667, 0.24705882, 1];

/** jsurf `scale_factor` — the surface's initial zoom. */
export const DEFAULT_ZOOM = 0.66;

/**
 * jsurf `rotation_matrix` (row-major 4×4) converted once to a quaternion with
 * Three's `Quaternion.setFromRotationMatrix`. Inverting it yields the initial
 * camera orientation (the camera orbits, so the surface's apparent rotation is
 * the inverse of the camera's).
 */
export const DEFAULT_ROTATION: Quaternion4 = [
  0.6704339210541185, 0.029780515085823554, -0.6057037759388971,
  -0.4275002069545708,
];

/**
 * jsurf' enabled lights 0,1,2 (`light_status_*`) as world-space directions
 * with intensities folded into the color. Positions point toward the light;
 * the renderer places a `DirectionalLight` along each direction.
 */
export const DEFAULT_LIGHTS: {
  dir: [number, number, number];
  color: [number, number, number];
}[] = [
  { dir: [-100, 100, 100], color: [0.5, 0.5, 0.5] },
  { dir: [100, 100, 100], color: [0.7, 0.7, 0.7] },
  { dir: [0, -100, 100], color: [0.3, 0.3, 0.3] },
];

/** jsurf `front_material_ambient_intensity`, as a grey ambient fill. */
export const DEFAULT_AMBIENT: [number, number, number] = [0.4, 0.4, 0.4];
