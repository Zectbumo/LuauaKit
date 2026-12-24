--!strict
local generate = require("./layout")
-- The input path is chosen at runtime, relative to this script.
local loadRecords = require
local function main(mode: string, path: string, ...: string)
  assert(mode and path, "usage: emit.luau -a wat|stores|js|wgsl module.luau [Record ...]")
  path = string.gsub(path, "%.luau$", "")
  if not string.match(path, "^[.@]") then
    path = "./" .. path
  end
  local names = {...}
  print(generate(mode, loadRecords(path), if #names > 0 then names else nil))
end

main(...)
