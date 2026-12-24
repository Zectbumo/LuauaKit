# Generating multiple record layouts

Start with a [Luaua module](#start-from-luaua) or a [storage schema](#try-it). Each record starts at offset zero and has its own stride and alignment. You choose the buffers, base addresses and record counts.

## Start from Luaua

Write a module that returns named factories. The simulation and the generator can require the same file. For example, [lights.luau](lights.luau) defines `Light` and `Pixel`.

```luau
--!strict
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
```

Luaua tables do not retain the insertion order of named properties. For a hand-written module with multiple records, list each record once in `__order`. The schema generator writes this list automatically. Fields always follow the order in `record.define`. Appending names to the command selects a subset while preserving declaration order.

Run `make from-luaua` at the repository root. It builds the pinned [Luaua CLI](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) and generates standalone Entity outputs plus `lights.wat`, `lights.stores`, `lights.js` and `lights.wgsl` beside the sample. For individual outputs, use [emit-luaua.sh](../../emit-luaua.sh). It preserves LF line endings even when the Windows Luaua CLI translates `print` output to CRLF.

```sh
sh emit-luaua.sh wat examples/layouts/lights.luau > lights.wat
sh emit-luaua.sh stores examples/layouts/lights.luau > lights.stores
sh emit-luaua.sh js examples/layouts/lights.luau > lights.js
sh emit-luaua.sh wgsl examples/layouts/lights.luau > lights.wgsl
```

Paths are relative to [emit.luau](../../emit.luau). The CLI executes the module, so use trusted inputs that leave stdout clear. Set `LUAUA` to select the executable. WAT exports one page of memory and setters such as `set_light_color`. The built-in Entity retains `set_position`. An explicit schema declaring Entity gets `set_entity_position`.

You can also call [layout.luau](../../layout.luau) directly. This script runs from a file in the repository root.

```luau
--!strict
local generate = require("./layout")
local records = require("./examples/layouts/lights")
local lights = records.Light.create(100)
lights[0].intensity = 1
print(generate("wgsl", records, {"Light"}))
```

The generator uses [reflection](#record-reflection) for field offsets, widths, alignment and stride. It needs no allocated rows, intermediate schema, WABT or C compiler. Use the twelve [storage formats and naming rules](#schema-rules) below. Keep CPU-only fields such as `bool` and `u8` in separate records and select the GPU records for emission.

## Try it

Follow the [build instructions](../../README.md) from the repository root. `make layouts` builds the generator and the [sample](records.schema). To try two different layouts, run the following in a shell.

```sh
make layouts
cat > lights.schema <<'EOF'
struct Light {
  id: u32,
  color: vec3f,
  intensity: f32,
}
struct Pixel { id: i32, uv: vec2f }
EOF

./emit js lights.schema
./emit luaua lights.schema > lights.luau
./emit wgsl - < lights.schema
./emit wat lights.schema > lights.wat
wat2wasm lights.wat -o lights.wasm
./emit stores lights.schema > lights.stores
./emit state lights.schema > lights.state.watm
```

`Light` has offsets 0, 16 and 28, a stride of 32 and an alignment of 16. `Pixel` has offsets 0 and 8, a stride of 16 and an alignment of 8. Both records can use `id`. For an element at index `i`, pass `base + i * Light.stride` as the first argument to a Light setter. The setter adds the field offset.

| Mode | Output for a supplied schema |
| --- | --- |
| `js` | One frozen, named export per record. Field values, `stride` and `align` are in bytes. |
| `wgsl` | Structs in declaration order. Add your own storage bindings and shader code. |
| `luaua` | A strict module returning a named `record.define` factory per struct. Save it with the `.luau` extension for Luaua's module loader. |
| `wat` | One module with an exported one-page memory and setters such as `set_light_color(base, r, g, b)` and `set_pixel_id(base, id)`. |
| `stores` | WAT module fields with internal functions such as `$store_light_color` and globals such as `$light_stride`. Supply memory in the enclosing module. See [check.wat](check.wat). |
| `state` | A macro fragment with byte constants such as `@Light_color` and `@Light_stride`, and one `wattoolkit.layout` custom section. Use [watpp and WABT annotations](../reload/README.md#declare-the-contract) to assemble it with your module fields. |

Each setter takes an `i32` byte address followed by one scalar per lane. Use `f32` parameters for floating point and `i32` for both integer types. Unsigned values retain all 32 bits. Setters leave padding untouched. The caller is responsible for aligned bases and sufficient space.

Omit the path to generate the original `Entity` outputs. This keeps existing calls such as `set_position` and `$store_position` and the global `$entity_stride` intact. Explicit schemas always qualify setter names, even for one record.

## Luaua packed records

[entity.luau](../../entity.luau) is the source module shared by the standalone demo and the ECS. To use it directly, save this as `move.luau` at the repository root.

```luau
--!strict
local Entity = require("./entity").Entity
local entities = Entity.create(10000)
entities[0].velocity = vector.create(2, 0, 0)
for i = 0, #entities do
  local row = entities[i]
  row.position += row.velocity * 0.5
end
assert(entities[0].position.x == 1)
```

Run `luau --fflags=DebugLuauRecords=true move.luau` with the CLI from [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/blob/251db2d2aa23d2097fae17ce3e958ea1bea52300/RECORDS.md). The fork uses zero-based indexing and half-open loops. Each factory creates a fixed-length array with zeroed fields. Entity retains its 32-byte stride and offsets 0, 12, 16 and 28.

All twelve schema types map directly to Luaua formats. Each field keeps its name and occupies one of the 64 available slots. The VM handles alignment and tail padding. The [native ECS example](../ecs/shared/NATIVE.md#native-storage) checks the VM's layout against JavaScript offsets before uploading the array to WebGPU.

`vec3f` uses the built-in vector value. The remaining vector formats expose live views with numeric `x`, `y`, `z` and `w` components up to the declared width. Assign a named table or a same-width view to copy all components, or write a component directly. For example, the [sample schema](records.schema) supports the following code from the repository root.

```luau
local layouts = require("./examples/layouts/records")
local sprite = layouts.Sprite.create(1)[0]
sprite.uv = {x = 0.25, y = 0.75}
sprite.tint.w = 1
local tile = layouts.Tile.create(1)[0]
tile.grid.x = -42
tile.extent.y = 4294967295
```

## Record reflection

Inspect a generated factory before allocating rows. The stride includes tail padding. Each field's size excludes padding.

```luau
local Entity = require("./entity").Entity
assert(record.sizeof(Entity) == 32)
assert(record.alignof(Entity) == 16)
assert(record.offsetof(Entity, "health") == 12)
for i, field in record.fields(Entity) do
  print(i, field.name, field.type, field.offset, field.size, field.align)
end
```

Run `make check-luaua`, or use `make check-luaua LUAUA=path/to/luau` to select another packed-records CLI. The [cross-check](check-luaua.sh) compares standalone WAT, internal stores, JavaScript and WGSL for Entity and the four schema-generated records. It also feeds the two hand-written light and pixel factories' WGSL to the WAT generator for comparison and validates the assembled Wasm. This optional check needs no GPU.

## Schema rules

Use one or more flat `struct Name { field: type, ... }` declarations. Commas separate fields and the final comma is optional. Spaces, tabs, LF, CRLF and `//` line comments are accepted. Fields appear in declaration order.

| Field types | Size in bytes | Alignment in bytes |
| --- | ---: | ---: |
| `f32`, `i32`, `u32` | 4 | 4 |
| `vec2f`, `vec2i`, `vec2u` | 8 | 8 |
| `vec3f`, `vec3i`, `vec3u` | 12 | 16 |
| `vec4f`, `vec4i`, `vec4u` | 16 | 16 |

The generator rounds each offset up to the field alignment and the final stride up to the largest alignment. A scalar can use the four bytes immediately after a three-lane vector. The schema covers storage buffers. Arrays as fields, nested records, matrices, attributes and full WGSL syntax are outside this subset.

- Use PascalCase for record types and camelCase for Luaua functions. Record names match `[A-Z][A-Za-z0-9]*`. Field names match `[A-Za-z][A-Za-z0-9_]*`.
- WAT functions and stride globals use snake_case. For example, `GPUBuffer.viewID` produces `set_gpu_buffer_view_id`. Luaua, JavaScript and WGSL retain the original names. WAT generation rejects collisions such as `viewID` and `view_id` in the same record.
- Names are case sensitive. Record names must be unique in the schema, field names within their record. Avoid WGSL keywords, WGSL reserved words and the generator names `Object`, `align` and `stride`.
- The WAT schema generator limits each call to 8,192 input bytes, 16 records, 64 fields per record, 63 bytes per identifier and 45,056 output bytes. An expanded WAT module can hit the output limit before the input limit. Split large schemas into separate files.

On failure `./emit` exits with a nonzero status, leaves stdout empty and prints the first diagnostic to stderr. Line and byte column are one-based. For example, `struct Bad { id:u32, id:i32 }` produces `E11` for the second `id`.

## Browser and Wasm API

Serve the repository root in a secure browser context. The [editor](index.html) generates text locally as you type. **Download** saves the selected output. The checks below the editor run only the built sample. They compare the six outputs with the CLI, check two records per layout including padding, then compare all 66 field words with a WebGPU readback. Without an adapter the GPU check is skipped.

Use [layout.js](../../layout.js) from a browser module at the project root. Instantiate once and reuse the function.

```js
import { createGenerator } from './layout.js';

const generate = await createGenerator();
const schema = 'struct Light { id: u32, color: vec3f, intensity: f32 }';
const offsets = generate(schema, 'js');
const shaderTypes = generate(schema, 'wgsl');
const packedRecords = generate(schema, 'luaua');
const state = generate(schema, 'state');
```

Each call returns a string or throws an error with `code`, `line` and `column`. Fixing the schema and calling the same function again clears the previous error.

To use `layout.wasm` directly, instantiate it without imports and use its exported memory.

1. Encode the schema as UTF-8. Check the byte count against `input_capacity()` and copy the bytes to `input_ptr()`.
2. Call `generate_schema(mode, byteCount)`. Modes 0 through 5 select `wat`, `js`, `wgsl`, `stores`, `state` and `luaua` in order. `generate(mode)` selects the built-in Entity instead.
3. A positive return value is the number of bytes to copy from `output_ptr()` before the next call. On zero, read `error_code()`, `error_line()`, `error_column()` and the NUL-terminated message at `error_message()`. Discard any partial output.
