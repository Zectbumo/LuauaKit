--!strict
return {
  Entity = record.define({
    {"position", "vec3f"},
    {"health", "f32"},
    {"velocity", "vec3f"},
    {"id", "u32"},
  }),
}
