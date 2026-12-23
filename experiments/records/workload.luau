-- The host prepends a literal kind so -O2 can fold representation branches.
local n = ...
local packed = kind == "buffer"
local Entity = if kind == "records" then record.define({
  {"position","vec3f"},{"health","f32"},{"velocity","vec3f"},{"id","u32"}
}) else nil
local alternate = if Entity then record.define({{"health","f64"}}).create(1)[0] else {health = 0}
alternate.health = 7

local function write(b, j, p, h, v, id)
  buffer.writef32(b,j,p.x)
  buffer.writef32(b,j+4,p.y)
  buffer.writef32(b,j+8,p.z)
  buffer.writef32(b,j+12,h)
  buffer.writef32(b,j+16,v.x)
  buffer.writef32(b,j+20,v.y)
  buffer.writef32(b,j+24,v.z)
  buffer.writeu32(b,j+28,id)
end

local function init()
  local a = if packed then buffer.create(32*n) elseif Entity then Entity.create(n) else table.create(n)
  for i = 0, n do
    local p, v = vector.create(i,2,3), vector.create(4,5,6)
    local h, id = i%8, 65536+i
    if packed then
      write(a,32*i,p,h,v,id)
    elseif kind == "tables" then
      a[i] = {position=p, health=h, velocity=v, id=id}
    elseif kind == "classes" then
      a[i] = Item({position=p, health=h, velocity=v, id=id})
    elseif kind == "userdata" then
      a[i] = view(i,p,h,v,id)
    else
      local e = a[i]
      e.position, e.health, e.velocity, e.id = p,h,v,id
    end
  end
  return a
end

local function sequential(a)
  for i = 0, n do
    if packed then
      local j = 32*i+12
      buffer.writef32(a,j,buffer.readf32(a,j)+1)
    else
      a[i].health += 1
    end
  end
end

local function random(a)
  local k = 0
  for i = 0, n do
    k = (k*21+1)%n
    if packed then
      local j = 32*k+12
      buffer.writef32(a,j,buffer.readf32(a,j)-1)
    else
      a[k].health -= 1
    end
  end
end

local function move(a, j)
  local x = buffer.readf32(a,j) + buffer.readf32(a,j+16)*0.125
  local y = buffer.readf32(a,j+4) + buffer.readf32(a,j+20)*0.125
  local z = buffer.readf32(a,j+8) + buffer.readf32(a,j+24)*0.125
  buffer.writef32(a,j,x)
  buffer.writef32(a,j+4,y)
  buffer.writef32(a,j+8,z)
end

local function integrate(a)
  for i = 0, n do
    if packed then
      move(a, 32*i)
    else
      local e = a[i]
      e.position += e.velocity * 0.125
    end
  end
end

local function conditional(a)
  for i = 0, n do
    if packed then
      local j = 32*i+12
      local h = buffer.readf32(a,j)
      if h > 3 then buffer.writef32(a,j,h+1) end
    else
      local e = a[i]
      if e.health > 3 then e.health += 1 end
    end
  end
end

local function mixed(a)
  local total = 0
  for i = 0, n do
    if packed then
      total += if i%2 == 0 then buffer.readf32(a,32*i+12) else alternate.health
    else
      local row = if i%2 == 0 then a[i] else alternate
      total += row.health
    end
  end
  return total
end

local function tick(a)
  for i = 0, n do
    if packed then
      local j = 32*i
      local h = buffer.readf32(a,j+12)
      if h > 3 then
        move(a,j)
        buffer.writef32(a,j+12,h-0.125)
      end
    else
      local e = a[i]
      if e.health > 3 then
        e.position += e.velocity * 0.125
        e.health -= 0.125
      end
    end
  end
end

local function pack(a, b)
  for i = 0, n do
    local e = a[i]
    write(b,32*i,e.position,e.health,e.velocity,e.id)
  end
end

return init, sequential, random, integrate, conditional, mixed, tick, pack
