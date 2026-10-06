# 01: Introduce the shading-backend seam

**What to build:** The ray-traced implicit-surface material takes an injected shading backend instead of hard-coding physical lighting. The current override-based physical lighting becomes the first backend behind a neutral interface, so rendering is pixel-identical. This prefactor makes the later architecture swap safe: every subsequent ticket changes only backend internals.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Decision — backend contract, from the design session:

```ts
interface ShadingBackend<P> {
  readonly channels: readonly ChannelSpec[];
  prepare(builder, lightsNode): PreparedShading;
  select(front: P, back: P, isFront: Node<"bool">): ChannelValues;
}

interface PreparedShading {
  shadeCore(inputs: HitShadingInputs, values: ChannelValues): Node<"vec4">;
}

interface HitShadingInputs {
  point: Vec3Node;
  normal: Node<"vec3">;
  viewDir: NormalizedVec3Node;
}
```

The material is generic over the backend type `B`; the surface material-property type is derived from `B`.

- [ ] The material consumes an injected backend; no lighting-model or material imports remain in the ray-tracer core.
- [ ] The existing physical lighting path (property overrides, lighting context, per-hit shade read) is reachable only through the backend interface.
- [ ] The surface material-property type is derived from the backend type parameter.
- [ ] Rendering is pixel-identical to before.
- [ ] `npm test`, `npm run build`, and `npm run test:gpu` are green.
