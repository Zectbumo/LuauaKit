--!strict
-- Generate storage-buffer declarations directly from Luaua record factories.
type Factory = {read create: (number) -> {read [number]: any}}
type Records = {read [string]: Factory}

-- Keep the same WGSL and toolkit name restrictions as layout.wat.
local reserved: {[string]: boolean} = {}
for word in string.gmatch([[
alias break case const const_assert continue continuing default
diagnostic discard else enable false fn for if let loop
override requires return struct switch true var while
NULL Self abstract active alignas alignof as asm asm_fragment
async attribute auto await become cast catch class co_await
co_return co_yield coherent column_major common compile compile_fragment
concept const_cast consteval constexpr constinit crate debugger
decltype delete demote demote_to_helper do dynamic_cast enum explicit
export extends extern external fallthrough filter final finally
friend from fxgroup get goto groupshared highp impl implements
import inline instanceof interface layout lowp macro macro_rules
match mediump meta mod module move mut mutable namespace new
nil noexcept noinline nointerpolation non_coherent noncoherent
noperspective null nullptr of operator package packoffset partition
pass patch pixelfragment precise precision premerge priv protected
pub public readonly ref regardless register reinterpret_cast require
resource restrict self set shared sizeof smooth snorm static
static_assert static_cast std subroutine super target template this
thread_local throw trait try type typedef typeid typename typeof
union unless unorm unsafe unsized use using varying virtual
volatile wgsl where with writeonly yield Object stride align
]], "%S+") do
  reserved[word] = true
end

local function checkName(name: string, pattern: string)
  assert(#name <= 63 and string.match(name, pattern) and not reserved[name],
    "invalid or reserved layout name: " .. name)
end

local function snakeCase(name: string): string
  name = string.gsub(name, "([A-Z]+)([A-Z][a-z])", "%1_%2")
  name = string.gsub(name, "([a-z0-9])([A-Z])", "%1_%2")
  name = string.gsub(name, "_+", "_")
  name = string.gsub(name, "_$", "")
  return string.lower(name)
end

local function emitSetter(out: {string}, symbol: string, scalar: string, offset: number, size: number)
  local lanes = size / 4
  local params = string.rep(" " .. scalar, lanes)
  table.insert(out, `  (func {symbol} (param i32{params})`)
  for lane = 0, lanes do
    table.insert(out, `    ({scalar}.store offset={offset + 4 * lane} (local.get 0) (local.get {lane + 1}))`)
  end
  table.insert(out, "  )")
end

-- A selection filters the declarations without changing their order.
local function declarationOrder(records: Records, order: {string}?, selection: {string}?): {string}
  local wanted: {[string]: boolean} = {}
  if selection then
    for _, name in selection do
      checkName(name, "^[A-Z][A-Za-z0-9]*$")
      assert(records[name], "unknown record: " .. name)
      assert(not wanted[name], "duplicate record: " .. name)
      wanted[name] = true
    end
  end
  local names: {string} = {}
  local seen: {[string]: boolean} = {}
  if order then
    for _, name in order do
      checkName(name, "^[A-Z][A-Za-z0-9]*$")
      assert(records[name], "unknown record in __order: " .. name)
      assert(not seen[name], "duplicate record in __order: " .. name)
      seen[name] = true
      if not selection or wanted[name] then
        table.insert(names, name)
      end
    end
  end
  for name in records do
    if name ~= "__order" then
      if order then
        assert(seen[name], "missing record in __order: " .. name)
      elseif not selection or wanted[name] then
        assert(#names == 0, "multiple records require an __order list in declaration order")
        table.insert(names, name)
      end
    end
  end
  assert(#names > 0, "expected at least one record")
  return names
end

local function generate(mode: string, module: {}, selection: {string}?): string
  assert(mode == "wat" or mode == "stores" or mode == "js" or mode == "wgsl", "expected wat, stores, js or wgsl")
  -- A required module has named properties, each with a distinct row type.
  -- Reflection checks each factory when we visit it by name.
  local records = module :: Records
  local order = (module :: {read __order: {string}?}).__order
  local names = declarationOrder(records, order, selection)
  local out: {string} = {}
  if mode == "wat" then
    table.insert(out, "(module")
    table.insert(out, '  (memory (export "memory") 1)')
  end
  local symbols: {[string]: boolean} = {}
  for _, name in names do
    checkName(name, "^[A-Z][A-Za-z0-9]*$")
    local factory = records[name]
    -- Keep the standalone Entity ABI shared by the original demo and the ECS.
    local stem = snakeCase(name)
    local prefix = if not order and name == "Entity" then "" else stem .. "_"
    if mode == "js" then
      table.insert(out, "export const " .. name .. " = Object.freeze({")
    elseif mode == "wgsl" then
      table.insert(out, "struct " .. name .. " {")
    end
    for _, field in record.fields(factory) do
      checkName(field.name, "^[A-Za-z][A-Za-z0-9_]*$")
      local format = field.type
      local vector = string.match(format, "^vec[234][fiu]$")
      assert(vector or string.match(format, "^[fiu]32$"),
        `{name}.{field.name}: unsupported storage format {format}`)
      if mode == "wat" or mode == "stores" then
        local scalar = if format == "f32" or string.sub(format, -1) == "f" then "f32" else "i32"
        local suffix = prefix .. snakeCase(field.name)
        local symbol = if mode == "stores" then "$store_" .. suffix else `(export "set_{suffix}")`
        assert(not symbols[symbol], "duplicate WAT symbol: " .. symbol)
        symbols[symbol] = true
        emitSetter(out, symbol, scalar, field.offset, field.size)
      elseif mode == "js" then
        table.insert(out, `  {field.name}: {field.offset},`)
      else
        table.insert(out, `  {field.name}: {format},`)
      end
    end
    if mode == "stores" then
      local stride = "$" .. stem .. "_stride"
      assert(not symbols[stride], "duplicate WAT symbol: " .. stride)
      symbols[stride] = true
      table.insert(out, `  (global {stride} i32 (i32.const {record.sizeof(factory)}))`)
    elseif mode == "js" then
      table.insert(out, `  stride: {record.sizeof(factory)},`)
      table.insert(out, `  align: {record.alignof(factory)}`)
      table.insert(out, "});")
    elseif mode == "wgsl" then
      table.insert(out, "}")
    end
  end
  if mode == "wat" then
    table.insert(out, ")")
  end
  return table.concat(out, "\n")
end

return generate
