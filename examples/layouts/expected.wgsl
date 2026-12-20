struct Sprite {
  id: u32,
  origin: vec3f,
  scale: f32,
  tint: vec4f,
  uv: vec2f,
}
struct Tile {
  id: i32,
  grid: vec2i,
  extent: vec2u,
}
struct Cluster {
  start: vec3i,
  mask: vec3u,
  lower: vec4i,
  upper: vec4u,
}
struct Counter {
  id: u32,
  change: i32,
  weight: f32,
}
