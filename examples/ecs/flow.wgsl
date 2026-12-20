// Project the moving unit cube onto a pair of winding streams.
// Wrapping and the vertical bend are display-only.
@group(0) @binding(0) var<storage, read> entities: array<Entity>;

struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
  @location(1) uv: vec2f,
}

@vertex fn particle(@builtin(instance_index) i: u32, @builtin(vertex_index) j: u32) -> Vertex {
  let e = entities[i];
  let p = fract(e.position);
  let lane = f32(e.id & 1u);
  let x = 2.0 * p.x - 1.0;
  let phase = 5.0 * x + 2.6 * lane + 0.85 * p.z;
  let y = 0.35 * sin(phase) + (p.y - 0.5) * (0.15 + 0.65 * p.z);
  let uv = array(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1),
                 vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1))[j];
  let dx = uv.x * e.velocity.x * 0.055;
  let dy = 1.75 * cos(phase) * dx + uv.y * 0.009;
  let tint = mix(vec3f(0.12, 0.81, 0.71), vec3f(1.0, 0.55, 0.21), lane);
  return Vertex(vec4f(x + dx, y + dy, 0, 1), tint * (0.22 + 0.008 * e.health), uv);
}

@fragment fn color(in: Vertex) -> @location(0) vec4f {
  return vec4f(in.color * max(0.0, 1.0 - dot(in.uv, in.uv)), 1.0);
}
