--!strict
-- Reconstruct the toolkit's JS and WGSL from the VM's actual record layouts.
local Entity = require("../../entity").Entity
local records = require("./records")
local js: {string} = {}
local wgsl: {string} = {}

local function emit(name: string, factory: {read create: (number) -> {read [number]: any}})
  table.insert(js, "export const " .. name .. " = Object.freeze({")
  table.insert(wgsl, "struct " .. name .. " {")
  for _, field in record.fields(factory) do
    table.insert(js, `  {field.name}: {field.offset},`)
    table.insert(wgsl, `  {field.name}: {field.type},`)
  end
  table.insert(js, `  stride: {record.sizeof(factory)},`)
  table.insert(js, `  align: {record.alignof(factory)}`)
  table.insert(js, "});")
  table.insert(wgsl, "}")
end

-- Factory tables are unordered. Keep the record order from the input schemas.
emit("Entity", Entity)
emit("Sprite", records.Sprite)
emit("Tile", records.Tile)
emit("Cluster", records.Cluster)
emit("Counter", records.Counter)
print(table.concat(js, "\n"))
print(table.concat(wgsl, "\n"))
