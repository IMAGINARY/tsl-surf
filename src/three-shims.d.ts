// Minimal ambient declarations. Three's ESM subpaths ship no bundled typings in
// this setup; TSL is dynamically typed here by design, so these modules are
// treated as `any` (bare module declarations).
declare module 'three';
declare module 'three/tsl';
declare module 'three/webgpu';
