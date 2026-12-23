--!strict
local Particle = record.define({{"position","vec3f"},{"active","bool"},{"health","f32"}})
local rows = Particle.create(100)
for i = 0, #rows do
  local e = rows[i]
  if e.active then
    e.health += 10
    e.position = vector.create(1,2,3)
  end
end
local function dynamic(fields: {{string}})
  return record.define(fields).create(1)[0]
end
assert(dynamic({{"x","u16"}}).x == 0)
