import {
  parseJsurf,
  jsurfToState,
  jsurfToWireState,
} from "../src/basic/jsurf.ts";

/**
 * jSurf `.jsurf` import conversion tests. Invoked from `algorithm.test.mjs` with
 * the shared `check`/`approx` helpers so every pure-logic assertion runs in one
 * bundle and shares a single pass/fail summary.
 */
export function runJsurfTests(check, approx) {
  const JSURF_SPHERE = `#jSurfer surface description
#Fri May 20 08:46:10 CEST 2011
front_material_specular_iIntensity=0.5
camera_type=ORTHOGRAPHIC_CAMERA
surface_parameter_a=1.0
camera_fov_y=60.0
front_material_color=1.0 0.20392157 0.42745098
background_color=1.0 1.0 1.0
scale_factor=0.15144944
front_material_ambient_intensity=0.4
front_material_diffuse_intensity=0.8
front_material_shininess=30.0
surface_equation=x^2+y^2+z^2-a^2
back_material_color=0.7019608 0.101960786 0.4627451
back_material_ambient_intensity=0.4
back_material_diffuse_intensity=0.8
back_material_specular_iIntensity=0.5
back_material_shininess=30.0
light_status_0=ON
light_status_1=ON
light_status_2=ON
light_position_0=-100.0 100.0 100.0
light_position_1=100.0 100.0 100.0
light_position_2=0.0 -100.0 100.0
light_intensity_0=0.5
light_intensity_1=0.7
light_intensity_2=0.3
`;

  const props = parseJsurf(JSURF_SPHERE);
  check("jsurf: parse equation", props.surface_equation === "x^2+y^2+z^2-a^2");
  check("jsurf: parse parameter", props.surface_parameter_a === "1.0");
  check("jsurf: parse comment skipped", props["#jSurfer"] === undefined);

  const fam = parseJsurf("# c\nkey = a\\\n  b\nx:y\n! bang\n");
  check("jsurf: continuation joins", fam.key === "ab");
  check("jsurf: colon separator", fam.x === "y");
  check("jsurf: bang comment skipped", fam["! bang"] === undefined);

  const conv = jsurfToWireState(JSURF_SPHERE);
  check("jsurf: sphere converts", conv.ok);
  if (conv.ok) {
    check("jsurf: no false warnings", conv.warnings.length === 0);
    check("jsurf: version", conv.state.version === "1");
    check("jsurf: parameter value", conv.state.parameters.a === 1);
    check("jsurf: front color", conv.state.positiveColor === "#ff346d");
    check("jsurf: back color", conv.state.negativeColor === "#b31a76");
    check("jsurf: background", conv.state.backgroundColor === "#ffffff");
    check("jsurf: orthographic fov", conv.state.fov === 0);
    check(
      "jsurf: rotation identity",
      conv.state.rotation.w === 1 &&
        conv.state.rotation.x === 0 &&
        conv.state.rotation.y === 0 &&
        conv.state.rotation.z === 0,
    );
    check("jsurf: opacity", conv.state.opacity === 1);
    check("jsurf: background opacity", conv.state.backgroundOpacity === 1);
    check(
      "jsurf: scale = 10^-scale_factor",
      approx(conv.state.scale, Math.pow(10, -0.15144944), 1e-12),
    );
  }

  const validated = jsurfToState(JSURF_SPHERE);
  check("jsurf: validated state", validated.ok);
  if (validated.ok) {
    check(
      "jsurf: validated color round-trip",
      validated.state.positiveColor.getHexString() === "ff346d",
    );
    check(
      "jsurf: validated scale",
      approx(validated.state.scale, Math.pow(10, -0.15144944), 1e-12),
    );
  }

  // rotation_matrix is the camera->clipping transform: the renderer rotation is
  // its inverse (conjugate). Rz(+90°) -> Rz(-90°) -> {w: √½, z: −√½}.
  const JSURF_ROTATED = `surface_equation=x
rotation_matrix=0.0 -1.0 0.0 0.0 1.0 0.0 0.0 0.0 0.0 0.0 1.0 0.0 0.0 0.0 0.0 1.0
scale_factor=0.5
`;
  const rotated = jsurfToState(JSURF_ROTATED);
  check("jsurf: rotated converts", rotated.ok);
  if (rotated.ok) {
    const q = rotated.state.rotation;
    check(
      "jsurf: rotation is inverse",
      approx(q.w, Math.SQRT1_2, 1e-9) && approx(q.z, -Math.SQRT1_2, 1e-9),
    );
    check(
      "jsurf: rotated scale",
      approx(rotated.state.scale, Math.pow(10, -0.5), 1e-12),
    );
  }

  // New-format files bake the zoom into surface_transform_matrix.
  const JSURF_SURFACE_SCALE = `surface_equation=x
surface_transform_matrix=4.0 0.0 0.0 0.0 0.0 4.0 0.0 0.0 0.0 0.0 4.0 0.0 0.0 0.0 0.0 1.0
`;
  const scaled = jsurfToWireState(JSURF_SURFACE_SCALE);
  check("jsurf: uniform surface scale folds into zoom", scaled.ok);
  if (scaled.ok)
    check(
      "jsurf: surface scale = 1/4",
      approx(scaled.state.scale, 0.25, 1e-12),
    );

  // Errors block the conversion.
  check(
    "jsurf: missing equation errors",
    jsurfToState("camera_type=ORTHOGRAPHIC_CAMERA").ok === false,
  );
  const badEquation = jsurfToState("surface_equation=x^2+");
  check(
    "jsurf: bad equation errors (equation)",
    badEquation.ok === false && badEquation.reason === "equation",
  );
  check(
    "jsurf: translation rejected",
    jsurfToState(
      "surface_equation=x\ntransform_matrix=1 0 0 5 0 1 0 0 0 0 1 0 0 0 0 1",
    ).ok === false,
  );
  check(
    "jsurf: non-uniform surface transform rejected",
    jsurfToState(
      "surface_equation=x\nsurface_transform_matrix=2 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1",
    ).ok === false,
  );

  // Ignored-but-representable features warn without blocking.
  const material = jsurfToWireState(
    "surface_equation=x\nfront_material_shininess=100\n",
  );
  check(
    "jsurf: material divergence warns",
    material.ok &&
      material.warnings.some((w) => w.message.includes("shininess")),
  );
  const light = jsurfToWireState("surface_equation=x\nlight_status_3=ON\n");
  check(
    "jsurf: light divergence warns",
    light.ok && light.warnings.some((w) => w.where === "light_status_0"),
  );
  check(
    "jsurf: warnings do not block validated state",
    jsurfToState("surface_equation=x\nfront_material_shininess=100\n").ok ===
      true,
  );

  // A perspective camera maps to a non-zero fov.
  const persp = jsurfToState(
    "surface_equation=x\ncamera_type=PERSPECTIVE_CAMERA\ncamera_fov_y=45.0\n",
  );
  check("jsurf: perspective fov", persp.ok && persp.state.fov === 45);
}
