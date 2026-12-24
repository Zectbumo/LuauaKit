# Game logic on direct WebGPU

See the [bytecode-to-Wasm JIT results](JIT.md) for the compiled and interpreted versions of the same table and class updates.

## Measured cost for 10,000 entities

**Experimental classes cut field resolution by 72.5% and cached table slots cut it by 20.0%.** The full CPU tick fell by 7.5% and 5.6% respectively. Of these three ways to feed the WAT packer, classes gave the shortest full CPU tick despite a slower Luaua update.

The earlier five-path run measured 129 µs to look up and check six fields per entity. A side-by-side control with the previous Wasm binary and the updated benchmark put both hash loops at 129–131 µs. The figures below use the hash baseline measured in the same rounds as the two alternatives.

### Field access for WAT packing

| Method | Resolve & check | WAT writes | Paired lookup saved | Paired pack saved | Paired CPU tick saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tables · hash | 127.5 | 34 | — | — | — |
| Tables · cached | 102 | 34 | 26 | 26 | 26 |
| Classes | 35 | 26 | 92 | 101 | 45.5 |

Times are in µs per 10,000 entities. Lookup includes the outer array traversal, value type checks and writing 60,000 addresses. WAT writes include reading the fields and building the packed records. The two probes run separately from the main benchmark. Paired savings compare timings from the same round against hash lookup. Medians of paired differences can differ from differences of medians.

### Complete comparison

Two fresh sessions of headless Chrome 159.0.8154.113 on Windows with hardware WebGPU (AMD RDNA-3) ran three page loads each. Each session loaded the standalone ECS example first. The comparison alternated normal and reversed order across loads. Builds used Emscripten 6.0.12, WABT 1.0.41 and the isolated server. All six comparisons passed reference, packed-byte, WGSL readback and pixel checks.

Values are microseconds per 10,000 entities. Each column is the median of six per-load statistics. The CPU columns are warm medians. The browser columns measure a single tick during rendering and elapsed time through submission. The GPU column is the median of the six render-pass means.

| Path | Update | Pack | Combined | In-frame tick | Through submit p50 | Through submit p95 | GPU pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WAT | 18 | 21 | 24 | 40 | 215 | 280 | 21.7 |
| Luaua → WAT | 19 | 21 | 27 | 50 | 225 | 295 | 21.4 |
| Luaua · buffer | 1,450.5 | 2,469.5 | 2,853.5 | 3,012.5 | 3,145 | 3,440 | 18.8 |
| Luaua · tables | 378 | 1,649 | 1,706 | 1,815 | 1,965 | 2,182.5 | 19.8 |
| Tables · hash → WAT | 379 | 162.5 | 543.5 | 607.5 | 742.5 | 860 | 18.2 |
| Tables · cached → WAT | 378.5 | 136 | 513 | 582.5 | 725 | 842.5 | 21.4 |
| Classes → WAT | 440 | 62 | 502.5 | 562.5 | 702.5 | 887.5 | 20.8 |

**CPU** — Across all six loads, classes had the shortest median tick among the three field access paths. The same Luaua loop took 61 µs longer to update classes than ordinary tables. That consumed much of the packing savings. The difference between the class and cached table tick medians was only 10.5 µs. The scene has fixed membership and simple motion. More simulation work per entity, changes to table shape or allocation and garbage collection could affect the ranking.

**Browser** — Paired median savings through submission were 30 µs with cached slots and 45 µs with classes compared with hash lookup. These timings were noisier than the isolated probes. Neither method won every browser run. Classes had the lowest median through submission among these three, while cached slots had the lowest p95.

**GPU** — All seven paths uploaded the same data and rendered identical pixels. The render-pass means varied across loads. Timestamps exclude upload and presentation.

## Workload

[Run the comparison](logic.html) after building it. All seven paths advance the [same seeded workload](../workload.wat) of 10,000 entities at a fixed 1/60 s step. Each checks live slots and component masks, advances three coordinates, and packs complete records with velocity, health and generation-based IDs. The [existing direct renderer](../gpu.js) uploads 320,000 bytes and submits one instanced draw to a 1880 × 590 canvas per path. They share one WebGPU device and [shader](../flow.wgsl).

| Path | State and iteration | Who packs the output |
| --- | --- | --- |
| WAT | Standalone ECS, original fused WAT loop | WAT |
| Luaua → WAT | Luaua owns the world and output buffers and calls a WAT kernel once per phase through the VM binding and JS | WAT |
| Luaua · buffer | Luaua owns and iterates the same nine-page structure of arrays as the WAT world | Luaua |
| Luaua · tables | Zero-based array of entity tables with position and velocity vectors | Luaua |
| Tables · hash → WAT | Same table creation, state and Luaua update function | WAT after six hash lookups |
| Tables · cached → WAT | Same tables and update | WAT after guarded slot reads |
| Classes → WAT | Experimental [Entity instances](entity.luaua) and the same Luaua update | WAT after reading fixed member offsets |

The two script-only paths use [Luaua code](logic.luaua) for spawning, filtering, simulation and packing. They have no WAT callback. Both use float vectors so multiplication and addition round separately as in WAT. The generated [Entity layout](../../../entity.js) supplies the output offsets. The [VM host](logic.cpp) keeps the buffers rooted, compiles at optimization level 2 and uses the interpreter built for Wasm. Each VM has a fixed 64 MiB memory. All renderers read the packed records directly from their respective memories.

### Reading fields from WAT

The last three paths keep spawn, movement, component membership and all mutable simulation state in Luaua. After the update, a C++ adapter compiled to Wasm looks up and type-checks six fields per entity in the pinned VM. It refreshes a 240,000-byte array of addresses in shared linear memory. The [WAT packer](table-pack.wat) reads the field values in place, selects live records with all three components, builds IDs and uses the generated Entity stores to write the Luaua-owned output buffer. There is no second copy of the simulation state. The usual WebGPU upload still happens.

This is a synchronous prototype for a fixed population of uniformly shaped tables or class instances. It depends on Luaua VM internals and the three-float vector layout. The VM roots the table array, field names and output. A table resize can invalidate field addresses, so the packer consumes them before the next VM call and refreshes them on every pack. All six fields must exist even on inactive rows.

The baseline calls `luaH_getstr` for each field. The cache stores one slot index per field across rows. Each access checks the bounds, key type and interned name. A miss falls back to the same hash lookup and refreshes that index. Resizing or changing field order can therefore affect performance.

Only the class VM enables `DebugLuauUserDefinedClasses` and `DebugLuauUserDefinedClassesRuntime`. The adapter resolves the six instance offsets by name once at startup and checks each object's class identity before indexing its members. All three paths check the same value types and rebuild the address list every pack. Class construction, initial lookup of member offsets and VM startup are outside the timers. None of these paths uses Luaua's native JIT.

## Build and run

From the repository root use the [toolkit prerequisites](../../../README.md), an activated Emscripten SDK, CMake 3.28 or later, Ninja and Python 3. This target fetches the pinned [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) commit [251db2d2](https://github.com/Zectbumo/Luaua/commit/251db2d2aa23d2097fae17ce3e958ea1bea52300) and skips SDL entirely.

```sh
make check-ecs
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/logic -G Ninja -DCMAKE_BUILD_TYPE=Release -DECS_LOGIC_ONLY=ON
cmake --build examples/ecs/shared/build/logic --target logic --parallel
python examples/ecs/shared/serve.py
```

Open `/examples/ecs/shared/logic.html` on the printed server address. Keep the tab in the foreground. **Run again** reloads the scripts and creates new worlds. Append `?reverse` to reverse the path order. The same build runs [native record arrays](logic.html?native), [packed userdata](logic.html?packed) and [the bytecode JIT](logic.html?jit). Rebuild the logic target for C++ changes and use `make ecs` for WAT changes. The scripts load from source.

## Reading the results

- **CPU** — After 50 warmup rounds, each of 101 rounds times five calls per path and phase. Path and phase order rotate. Update measures movement with no output. Pack scans unchanged state and writes the GPU records. Combined measures the full tick. The first four paths fuse update and packing in one pass. The last three call the same Luaua update, resolve the fields and pack them in WAT. Both Pack and Combined include the lookup. The isolated timings need not add up to Combined.
- **Browser** — After 20 warmups, each of 101 animation frames draws all seven worlds once, rotating the order. Tick times the complete update and pack inside the renderer. To submit includes that tick, upload, encoding and queue submission. Rest subtracts each frame's actual tick. Presentation and waiting for completion are excluded. This is a shared-page workload, so rendering times can be affected by the other paths.
- **GPU** — A separate series uses 101 render-pass timestamp pairs per path, including zero intervals from quantization. Timestamp support is optional. Without a WebGPU adapter the page reports CPU results alone.
- **Validation** — Each path must produce 10,000 records and match the 12-step independent JS reference byte for byte. The page compares split and combined outputs across the paths, checks WGSL readback and compares nonblank canvas pixels before and after timing.
- **CSV** — Each download contains 707 rows. Match by path and round within a series. The CPU, browser, GPU and lookup diagnostics run separately. The page reports medians except where labeled. The field comparison subtracts `cachedWat` or `classesWat` from `tablesWat` in each round before taking the median. The separate script comparison subtracts `tablesWat` from `tables`.
- **Lookup diagnostics** — Each of 101 rounds measures five field refreshes on unchanged tables, followed by five WAT writes using the last set of addresses. The three field access paths have `lookup_us` and `write_us` values. These probes isolate the work without adding timers to the main comparison.
