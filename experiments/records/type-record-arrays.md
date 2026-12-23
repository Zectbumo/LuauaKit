# Runtime-defined packed record arrays

## Summary

Introduce an experimental `record.define` library function that creates a fixed-layout array factory. Array elements are references supporting normal property reads and writes. The schema is a runtime object. Compilation and execution require no static type information or grammar changes.

## Motivation

Simulation snapshots, audio parameters and geometry data often consist of large numbers of small, homogeneous records. Mutable tables provide familiar code and flexible object lifetimes. Byte buffers provide compact storage. Converting between them costs memory and time, and hand-maintained offsets can drift from the intended format.

The goal is to make compact data convenient for untyped and typed code alike. Existing buffer performance is the comparison that matters for compiled execution. The prototype has yet to establish a speed advantage there.

## Design

```lua
local Body = record.define({
  {"position", "vec3f"},
  {"health", "f32"},
  {"velocity", "vec3f"},
  {"id", "u32"},
})

local bodies = Body.create(10000)
local function heal(body)
  body.health += 10
end

heal(bodies[1])
for i = 1, #bodies do
  local body = bodies[i]
  body.position += body.velocity * 0.125
end
```

Use upstream Luau's one-based array convention. `record.define` consumes a dense, ordered list of one to 64 two-element lists. The first element is a nonempty unique string without NUL bytes. The second is a supported format string. Invalid definitions raise an error. The factory is read-only and independent of subsequent changes to the input.

`create(count)` requires a nonnegative integral number and limits the payload to 1 GiB. It returns a fixed-length, zero-initialized array. Reading an integer position in `1..#array` returns a reference. Positions outside this range, fractional positions and replacement of a row raise errors. The length of an empty array is zero.

`row.x` and `row["x"]` access the same field. Unknown fields and incompatible stores raise an error before mutation. Rows compare equal when they refer to the same array and position and may be used as table keys. A row remains valid until unreachable and keeps the entire allocation alive. Arrays and rows return `"record"` from `type`. Row replacement, resizing, user metatables, pointer arithmetic and nested references are outside this proposal.

Scalar formats align to their width. Signed and unsigned 8-, 16- and 32-bit integers use `i8` through `u32` and require integral numbers in range. Numeric strings are rejected. `f32` and `f64` store floating-point numbers at the specified precision. `bool` uses a byte and requires a boolean. `vec3f` occupies 12 bytes aligned to 16, storing three binary32 vector lanes. Fields follow declaration order with the minimum required padding. Round stride to the largest alignment. The example has offsets 0, 12, 16 and 28 and stride 32. The initial API uses native byte order. Hosts must convert for a wire format where required.

An embedding API returns a borrowed read-only payload, count, stride and field count. A second query by zero-based field ordinal returns name, format and offset. Host code must keep the array rooted and prevent concurrent mutation for the duration of a read. Script code receives no pointer.

The interpreter can reuse field bytecode and predict a field ordinal, checking the actual key and descriptor before use. Native code may specialize only after equivalent guards and must fall back if the key, schema or value changes. The type checker may expose literal schema properties for diagnostics and completion. Dynamic schema fields remain permissive. Neither type inference nor annotations may select runtime storage or remove required checks.

## Drawbacks

A row retaining a large array can be surprising. A new tag affects the VM, collector, table keys, debugger, native backends, analysis and embedders. The original 0.745 experiment exhausted its four-bit table-key tag budget. Recheck this limit on each target version. A structural editor view can also suggest unsupported table operations. Floating-point narrowing is visible on readback.

In a preliminary x64 fork experiment at 10,000 rows, records saved 83% of table memory but offered essentially no memory advantage over buffers. Native inline guards cut the record tick from 211 to 103 µs and increased generated code size by about a third. Explicit buffers took 85.6 µs and optimized C++ took 4.9 µs. Interpreted records took 243.65 µs versus 235.95 µs for tables. The results support further comparison before adoption.

## Alternatives

Keep buffers and generate named accessor functions from a schema. This retains the established storage representation and avoids new value tags. Another option is a reusable mutable cursor, at the cost of surprising aliasing when it escapes. A host can allocate userdata per row and provide direct getters, with additional storage and binding costs. Classes remain preferable where behavior, independent lifetimes or reference-valued fields matter. Deferring this proposal preserves all of those options.

## Prior Art

[Luau byte buffers](https://rfcs.luau.org/type-byte-buffer.html) provide the existing binary access model. [Buffer metatables](https://github.com/luau-lang/rfcs/pull/155) explore customization. [Classes](https://github.com/luau-lang/rfcs/pull/242) address object shape and behavior. The [struct-buffer discussion](https://github.com/luau-lang/rfcs/pull/195#issuecomment-6425272181) highlights the conflict between gradual typing and compilation that requires a known layout. Here the factory computes the layout at runtime and every array carries it. [LuaJIT FFI](https://luajit.org/ext_ffi.html) illustrates specialized access to C data. This proposal omits C declarations, arbitrary pointers, foreign calls and unmanaged allocation.
