/**
 * Predefined surface expressions for the preset dropdown.
 *
 * Each preset carries the expression source plus optional UI metadata:
 * - `parameters`: initial values of the expression's parameters (applied via
 *   the parameter panel).
 * - `zoom`: offset on the zoom slider's default (0.5), matching the old
 *   SURFER convention — the effective zoom is 0.5 + zoom, clamped to the
 *   slider range. Positive offsets zoom out (smaller surface), negative in.
 */
export interface SurfacePreset {
  /** Display name in the dropdown. */
  name: string;
  /** Expression source, copied verbatim into the equation input. */
  expression: string;
  /** Initial parameter values, if the expression uses any. */
  parameters?: Record<string, number>;
  /** Offset on the zoom slider default (0.5); see above. */
  zoom?: number;
}

/** A labelled group of presets (rendered as an <optgroup>). */
export interface SurfacePresetGroup {
  label: string;
  presets: SurfacePreset[];
}

export const PRESET_GROUPS: SurfacePresetGroup[] = [
  {
    label: "Algebraic",
    presets: [
      {
        name: "Kummer Quartic",
        parameters: { a: 1 },
        expression:
          "(x^2+y^2+z^2-(0.5+a)^2)^2-(3*((0.5+a)^2)-1)/(3-((0.5+a)^2))*(1-z-sqrt(2)*x)*(1-z+sqrt(2)*x)*(1+z+sqrt(2)*y)*(1+z-sqrt(2)*y)",
      },
      {
        name: "Barth Sextic",
        parameters: { a: 1 },
        expression:
          "4*((a*(1+sqrt(5))/2)^2*x^2-y^2)*((a*(1+sqrt(5))/2)^2*y^2-z^2)*((a*(1+sqrt(5))/2)^2*z^2-x^2)-1*(1+2*(a*(1+sqrt(5))/2))*(x^2+y^2+z^2-1)^2",
      },
      {
        name: "Labs Septic",
        parameters: { a: 1 },
        expression:
          "b=a*(-0.140106854987124776454220549858);x^7-21*x^5*y^2+35*x^3*y^4-7*x*y^6+7*x^6+21*x^4*y^2+21*x^2*y^4+7*y^6-57*x^4-114*x^2*y^2-57*y^4+(24/7*b^2+768/49*b+800/7)*x^2+(24/7*b^2+768/49*b+800/7)*y^2+(-149808/2401*b^2+3216/343*b-147584/2401)+(-49*b^2+7*b-52)*x^4*z+(-98*b^2+14*b-104)*x^2*y^2*z+(-49*b^2+7*b-52)*y^4*z+(128/7*b^2+704/49*b+128/7)*x^2*z+(128/7*b^2+704/49*b+128/7)*y^2*z+(-1632/343*b^2+16/7*b-192/343)*z+(-98*b^2+14*b-101)*x^4*z^2+(-196*b^2+28*b-202)*x^2*y^2*z^2+(-98*b^2+14*b-101)*y^4*z^2+(3016/7*b^2-2904/49*b+440)*x^2*z^2+(3016/7*b^2-2904/49*b+440)*y^2*z^2+(-17440/343*b^2+416/49*b-17040/343)*z^2+(-49*b^2+7*b-50)*x^4*z^3+(-98*b^2+14*b-100)*x^2*y^2*z^3+(-49*b^2+7*b-50)*y^4*z^3+(5776/7*b^2-5648/49*b+5888/7)*x^2*z^3+(5776/7*b^2-5648/49*b+5888/7)*y^2*z^3+(-313136/343*b^2+6288/49*b-319264/343)*z^3+(3680/7*b^2-3608/49*b+536)*x^2*z^4+(3680/7*b^2-3608/49*b+536)*y^2*z^4+(-592240/343*b^2+11856/49*b-603856/343)*z^4+(816/7*b^2-800/49*b+832/7)*x^2*z^5+(816/7*b^2-800/49*b+832/7)*y^2*z^5+(-458832/343*b^2+1312/7*b-467840/343)*z^5+(-166272/343*b^2+3328/49*b-169536/343)*z^6+(-166272/2401*b^2+3328/343*b-169536/2401)*z^7",
      },
      {
        name: "Chmutov Octic",
        parameters: { a: 0 },
        expression:
          "-2*a/125+x^8+y^8+z^8-2*x^6-2*y^6-2*z^6+1.25*x^4+1.25*y^4+1.25*z^4-0.25*x^2-0.25*y^2-0.25*z^2+0.03125",
      },
      {
        name: "Endraß Octic",
        parameters: { a: 1 },
        zoom: -0.1,
        expression:
          "pi=3.14159265359;a*(-1/4*(1-sqrt(2))*(x^2+y^2)^2+(x^2+y^2)*((1-1/sqrt(2))*z^2+1/8*(2-7*sqrt(2)))-z^4+(0.5+sqrt(2))*z^2-1/16*(1-12*sqrt(2)))^2-(cos(0*pi/4)*x+sin(0*pi/4)*y-1)*(cos(pi/4)*x+sin(pi/4)*y-1)*(cos(2*pi/4)*x+sin(2*pi/4)*y-1)*(cos(3*pi/4)*x+sin(3*pi/4)*y-1)*(cos(4*pi/4)*x+sin(4*pi/4)*y-1)*(cos(5*pi/4)*x+sin(5*pi/4)*y-1)*(cos(6*pi/4)*x+sin(6*pi/4)*y-1)*(cos(7*pi/4)*x+sin(7*pi/4)*y-1)",
      },
      { name: "Ball", zoom: 0.2, expression: "x^2+y^2+z^2-1" },
      { name: "Cube", zoom: 0.2, expression: "k = 6; x^k+y^k+z^k-1" },
      {
        name: "Citric",
        zoom: 0.2,
        expression: "x^2+z^2-1/3*(1+y)^3*(1-y)^3",
      },
      { name: "Ding Dong", zoom: 0.1, expression: "x^2+y^2+z^3-z^2" },
      { name: "Hummingbird", zoom: 0, expression: "x^3+x^2*z^2-y^2" },
      { name: "Vis a Vis", zoom: 0.2, expression: "x^2-x^3+y^2+y^4+z^3-z^4" },
      {
        name: "Sweet",
        zoom: 0.1,
        expression: "(x^2+9/4*y^2+z^2-1)^3-x^2*z^3-9/80*y^2*z^3",
      },
      {
        name: "Parabolic Ring Cyclide",
        zoom: 0.2,
        parameters: { a: 1 / 4 },
        expression: "k=a*2;(x+(k/2-1))*(x^2+y^2+z^2-k^2/4)+z^2",
      },
      {
        name: "Torus",
        parameters: { a: 0.5 },
        zoom: 0.1,
        expression: "r=a; R=1; (x^2+y^2+z^2+R^2-r^2)^2-4*R^2*(x^2+y^2)",
      },
      {
        name: "Cayley Nodal Cubic",
        expression:
          "x^2+y^2+z^2-x^2*y-x^2*z-y^2*x-y^2*z-z^2*x-z^2*y+2*x*y*z-1/4",
      },
      { name: "Cuspidal Cubic", zoom: 0.3, expression: "y^2-x^3-x^2*z^2" },
      {
        name: "Steiner Roman Surface",
        parameters: { a: 1 },
        zoom: 0.2,
        expression: "x^2*y^2+y^2*z^2+z^2*x^2-2*a*x*y*z",
      },
      { name: "Bohemian Dome", zoom: 0.2, expression: "x^2+y^4+z^4-1/4" },
      { name: "Plücker Conoid", zoom: 0.2, expression: "x^2+y^2-x^2*z" },
      {
        name: "Cross Cap",
        zoom: 0.2,
        expression: "4*x^2*(x^2+y^2+z^2+z)+y^2*(y^2+z^2-1)",
      },
      { name: "Whitney Umbrella", zoom: 0.3, expression: "x^2*z-y^2" },
      {
        name: "Hyperboloid of One Sheet",
        zoom: 0.1,
        expression: "x^2+y^2-z^2-1/4",
      },
      { name: "Monkey Saddle", zoom: 0.1, expression: "z-x^3+3*x*y^2" },
      {
        name: "Cassinian",
        parameters: { a: 1.1 },
        zoom: 0.2,
        expression: "(x^2+y^2+z^2)^2-2*(x^2-y^2)+1-a^4",
      },
      {
        name: "Togliatti Quintic",
        zoom: -0.3,
        expression:
          "w=1; 64*(x-w)*(x^4-4*x^3*w-10*x^2*y^2-4*x^2*w^2+16*x*w^3-20*x*y^2*w+5*y^4+16*w^4-20*y^2*w^2)-5*sqrt(5-sqrt(5))*(2*z-sqrt(5-sqrt(5))*w)*(4*(x^2+y^2-z^2)+(1+3*sqrt(5))*w^2)^2",
      },
    ],
  },
  {
    label: "Non-algebraic",
    presets: [
      {
        name: "Gyroid",
        parameters: { a: 0 },
        zoom: -0.15,
        expression: "cos(x)*sin(y) + cos(y)*sin(z) + cos(z)*sin(x) + a",
      },
      {
        name: "Schwarz P",
        parameters: { a: 0 },
        zoom: -0.15,
        expression: "cos(x)+cos(y)+cos(z)+a",
      },
      {
        name: "Interleaved Tori",
        parameters: { a: 0.4 },
        zoom: -0.1,
        expression:
          "r=a/2; R=.9; ((sin(x)^2+y^2+z^2+R^2-r^2)^2-4*R^2*(sin(x)^2+y^2))*((cos(x)^2+y^2+z^2+R^2-r^2)^2-4*R^2*(cos(x)^2+z^2))",
      },
      {
        name: "Schwarz D",
        parameters: { a: 0 },
        zoom: -0.15,
        expression:
          "sin(x)*sin(y)*sin(z)+sin(x)*cos(y)*cos(z)+cos(x)*sin(y)*cos(z)+cos(x)*cos(y)*sin(z)+a",
      },
      {
        name: "Neovius",
        parameters: { a: 0 },
        zoom: -0.15,
        expression: "3*(cos(x)+cos(y)+cos(z))+4*cos(x)*cos(y)*cos(z)+a",
      },
      {
        name: "Fischer-Koch S",
        parameters: { a: 0 },
        zoom: -0.15,
        expression:
          "cos(2*x)*sin(y)*cos(z)+cos(2*y)*sin(z)*cos(x)+cos(2*z)*sin(x)*cos(y)+a",
      },
      {
        name: "Rippled Sphere",
        parameters: { a: 0.15 },
        zoom: 0.2,
        expression: "x^2+y^2+z^2-(1+a*sin(18*z))^2",
      },
      {
        name: "Dimpled Trig",
        zoom: -0.1,
        expression: "sin(x)*sin(y)+sin(y)*sin(z)+sin(z)*sin(x)+x^2+y^2+z^2-2",
      },
      { name: "Catenoid", zoom: 0.2, expression: "x^2+y^2-cosh(z)^2/4" },
      {
        name: "Damped Sine Ripple",
        zoom: 0,
        expression: "z-sin(x^2+y^2)/(1+x^2+y^2)",
      },
    ],
  },
];
