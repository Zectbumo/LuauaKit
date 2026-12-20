export const Sprite = Object.freeze({
  id: 0,
  origin: 16,
  scale: 28,
  tint: 32,
  uv: 48,
  stride: 64,
  align: 16
});
export const Tile = Object.freeze({
  id: 0,
  grid: 8,
  extent: 16,
  stride: 24,
  align: 8
});
export const Cluster = Object.freeze({
  start: 0,
  mask: 16,
  lower: 32,
  upper: 48,
  stride: 64,
  align: 16
});
export const Counter = Object.freeze({
  id: 0,
  change: 4,
  weight: 8,
  stride: 12,
  align: 4
});
