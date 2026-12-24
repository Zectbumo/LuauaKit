--!strict
-- Use these factories for simulation and as the input to emit.luau.
return {
  __order = {"Light", "Pixel"},
  Light = record.define({
    {"id", "u32"},
    {"color", "vec3f"},
    {"intensity", "f32"},
  }),
  Pixel = record.define({
    {"id", "i32"},
    {"uv", "vec2f"},
  }),
}
