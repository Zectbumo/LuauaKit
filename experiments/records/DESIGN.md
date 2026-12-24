# Runtime layout and implementation

## Contract

```lua
local Entity = record.define({
  {"position", "vec3f"}, {"health", "f32"},
  {"velocity", "vec3f"}, {"id", "u32"},
})
local rows = Entity.create(10000)

local function heal(row)
  row.health += 10
end

heal(rows[0])
for i = 0, #rows do
  local row = rows[i]
  row.position += row.velocity * 0.125
end
```

The default-off `DebugLuauRecords` flag registers a library when the host opens standard libraries. The library snapshots a dense list of 1–64 name/format pairs using raw table access. Names must be unique nonempty strings without embedded zero bytes. Dictionary entries, holes, unknown formats and malformed pairs fail. The returned factory is a read-only table containing a closure over an inaccessible schema. Mutating the input has no effect. Defining the same fields twice makes two independent factories.

`create` accepts a number representing a nonnegative integer with `count * stride <= 2^30`. The VM checks by division before multiplying. The limit follows the buffer payload cap. A host may impose a tighter allocation budget. Each array has fixed extent, including zero. `#array` gives the count. Luaua accepts integer-valued numeric indices in `[0,count)`. A row can be passed around, compared, used as a table key and mutated by named or computed string field. Invalid fields, indexing a row, replacing a row, taking a row's length or assigning an invalid value raises an error. Array and row both have runtime type `record`. Identity includes owner and index. One retained row pins the entire array.

### Binary layout

The payload starts at a 16-byte boundary. Round the cursor up to each field's alignment in declaration order, advance it by the field size, then round the stride up to the maximum alignment. All payload and padding bytes start at zero. A component write changes just its four bytes. Whole-field assignments leave adjacent fields and padding untouched. No GC references or dynamic tags occur in payload bytes.

| Format | Bytes | Alignment | Script conversion |
| --- | ---: | ---: | --- |
| i8, u8 | 1 | 1 | signed or unsigned integer |
| i16, u16 | 2 | 2 | signed or unsigned integer |
| i32, u32 | 4 | 4 | signed or unsigned integer |
| f32 | 4 | 4 | number rounded to binary32 |
| f64 | 8 | 8 | binary64 number |
| bool | 1 | 1 | boolean stored as 0 or 1 |
| vec2f, vec2i, vec2u | 8 | 8 | live view with x and y |
| vec3f | 12 | 16 | first three built-in vector lanes as binary32 |
| vec3i, vec3u | 12 | 16 | live view with x, y and z |
| vec4f, vec4i, vec4u | 16 | 16 | live view with x, y, z and w |

The vector suffix selects f32, i32 or u32 storage. The eight view formats expose components as numbers. Assign a named table or a same-width view to copy all lanes. The VM checks the entire assignment before changing storage. The original vec3f layout retains built-in vector arithmetic. See the [Luaua generation example](../../examples/layouts/README.md#luaua-packed-records).

Integer fields require Luaua numbers within the exact signed or unsigned range. Fractions, NaNs, infinities, numeric strings and out-of-range writes fail before mutation. For example, i32 accepts −2147483648 through 2147483647. All these integers read back exactly as numbers. Floating-point fields accept numbers including nonfinite values. The tested IEEE configuration rounds to nearest, ties to even, with f32 overflow to signed infinity. NaN payload preservation is unspecified. The VM uses native byte order, little-endian on the tested target. Cross-endian transport requires conversion. For vec3f only, the optional fourth built-in vector component is discarded on store and zero on read. Only the default three-float build was measured.

The example maps position to 0, health to 12, velocity to 16 and id to 28. The stride is 32. For a contrasting layout, `u8, f64, bool` has offsets 0, 8 and 16 with stride 24. Check the target C ABI, shader address space or serialization format before relying on this packing convention.

## Storage and tracing

`VM/src/lrecord.cpp` uses one allocation for the schema header and trailing descriptors and one per array for its header, alignment slack and data. A factory also needs a table and a C closure. Each descriptor carries an interned name, format and offset. The array shares the descriptor pointer and keeps the schema live. Neither object resizes. The GC marks array → schema → strings, a bounded traversal independent of the number of rows. The collector frees the exact allocated size and the debugger enumerates both edge kinds.

In the original 0.745 build on MSVC x64, `sizeof(TValue)` and `sizeof(TKey)` stay at 16 bytes and `sizeof(GCObject)` stays at 224 bytes. A record header is 40 bytes, with 15 bytes reserved for alignment in each array and 16 bytes per descriptor in a schema. The unmodified and patched `global_State` sizes are 21,904 and 22,256 bytes. The extra 352 bytes comprise two tag-indexed pointers and one page set. This applies even with the library disabled. The tag shifts internal enum values and consumes the last four-bit table-key slot once the dead-key marker is included. A static assertion guards that limit. Embedders must rebuild.

A TValue uses its GC pointer for the owner and its existing extra word for −2 (hidden schema), −1 (array), a validated nonnegative row index or a vector view at −3 and below. A view encodes its aligned byte offset and a three-bit format index. Like a row, it keeps the whole array alive. Repeated indexing allocates nothing. The VM uses the same pair for raw equality, comparisons, hash lookup, key reinsertion and table search. Allocation of boxed vector values in a double-vector build is a separate consideration.

## Interpreter and native execution

Ordinary GETTABLE, GETTABLEN, GETTABLEKS, SETTABLEKS and length operations reach the VM through existing bytecode. Dynamic strings use the checked descriptor lookup. Constant keys predict an ordinal in the instruction's C byte. On each hit, the VM checks bounds and interned name and uses the current descriptor's format and offset. On a miss it searches the schema and updates the prediction. An ordinal from a table or another schema is never sufficient on its own. There are no embedded GC addresses or references to mutable source tables.

The CodeGen field helpers implement the same cache. In `CodeGen/src/IrLoweringX64.cpp` the existing table path remains first. The generated helper blocks can now skip a call after spilling live values and checking tags. Numeric indexing uses the existing exact-index conversion, an array sentinel check and an unsigned extent comparison. Negative values and the NaN conversion sentinel fail. Constant numeric indexing can still use the generic helper.

The x64 inline path rejects negative sentinels, checks the dynamic ordinal and name, and computes the byte address from the current immutable stride and offset. Positive row indices are proven in range at construction, so the field path omits a second upper-bound test. A vec3f access moves eight bytes and four bytes separately. This protects the neighboring scalar and avoids reading beyond the final field. An f32 access converts between double and float. Writes guard the source tag before touching storage. All misses, other formats and non-default vector configurations use checked helpers. The optional `DebugLuauRecordHelpersOnly` flag isolates their cost.

The implementation reuses existing vector arithmetic and code generation. It does not fuse an update loop or hoist schema checks. A further optimization would require a dominating guard on an invariant array, a safepoint-safe reference to its owner, an induction-variable range proof and deoptimization to the original operation before any uncommitted store. Per-site guards currently add code to unrelated native modules when enabled. An IR-level alternative should use runtime feedback to restrict expansion to observed record sites, compare code size and share lowering between x64 and ARM64. ARM64 currently has the generic VM and cached CodeGen helpers. It was not executed here.

## Analysis

The global declaration models a factory, read-only numeric index and dynamic row. The new solver's `MagicRecordDefine` handles direct literal lists using sealed structural row properties. It maps vector, boolean and numeric fields to their script types and supplies field locations for editor consumers. A misspelled field, wrong value type and index assignment are diagnosed in the checked examples. Dynamic schemas and the old solver use the permissive row result. The structural approximation can admit table-only operations that would fail at runtime. It cannot prove numeric ranges or valid indices. Editor autocomplete was not exercised interactively. Removing annotations or skipping analysis leaves runtime behavior unchanged.

## Embedding

```cpp
unsigned count, stride, fields;
const void* data = lua_torecordarray(L, index, &count, &stride, &fields);
if (data && fields > 0) {
  const char* type;
  unsigned offset;
  const char* name = lua_recordfield(L, index, 0, &type, &offset);
  // Inspect the descriptor and copy bytes while the array remains rooted.
}
```

The functions accept an array stack index and optional outputs. Invalid objects or ordinals return null. Ordinals and offsets are always zero-based. Check name, type, offset and stride before consuming a layout. The pointers are borrowed and read-only. Keep the array rooted on the stack or in a strong registry reference, exclude concurrent accesses, and copy before asynchronous use or release. GC does not relocate the rooted allocation. Script writes are immediately visible, so avoid re-entering script during a snapshot. Use `memcpy` for scalar reads to avoid aliasing. There is no script-accessible pointer, external memory attachment or host mutation API.

## Prior art and upstream port

- [Struct-buffer sugar and its rejection](https://github.com/luau-lang/rfcs/pull/195#issuecomment-6425272181) raise the cost of syntax and the difficulty of relying on gradual types across compilation boundaries. Here a runtime value carries every required guarantee.
- [Byte buffers](https://rfcs.luau.org/type-byte-buffer.html) already provide compact storage and efficient compiled access. Generated accessors are the strongest low-cost alternative. [Buffer metatables](https://github.com/luau-lang/rfcs/pull/155) could improve syntax, but a design would still need to represent and retain individual row views.
- [Classes](https://github.com/luau-lang/rfcs/pull/242) address object behavior and member structure. Tagged fields and separately owned instances have different storage costs. [LuaJIT FFI](https://luajit.org/ext_ffi.html) demonstrates the value of specializing structured data access. Its broader native binding and pointer model is outside this sandbox.
- The [contribution guide](https://github.com/luau-lang/luau/blob/master/CONTRIBUTING.md) requests an issue first. Seek design feedback and a champion under the [RFC process](https://github.com/luau-lang/rfcs/blob/master/README.md) before submitting a feature patch.

1. Start with [Luau 0.751](https://github.com/luau-lang/luau/tree/658989e5a686c2983fc47bbf28c20a4733aef232), the fork's recorded base. Port the VM tag, GC, hashing, API and sources as one change. Recheck tag space and tagged page sets against the target revision. Preserve upstream table and numeric behavior.
2. Change `kRecordBase` to 1. It controls raw schema positions, numeric lookup and x64 normalization. Leave ordinals and physical offsets at zero. Retain upstream GETTABLEN decoding and inclusive numeric loops. Rewrite the examples as `for i = 1, #rows do`, using `i-1` for a byte index. Recompile scripts with the target compiler.
3. Port the library flag and analysis hook separately. Match the target branch's solver interfaces. Confirm that untyped and annotated code see identical runtime validation and that the disabled global remains unavailable.
4. Bring over the helper dispatch before the guarded specialization. Check ABI, register preservation, fallback PCs, vector width and generated bounds on each supported backend. Measure code growth and test equivalent stock, disabled and enabled binaries on each platform.
5. Run target-branch conformance, GC and sandbox checks plus representative non-record applications and the translated benchmark before proposing an upstream implementation. Keep the browser JIT independent. The feature commits target the pinned fork. Verify each change against upstream.
