# Native Luaua packed records

[Open the eight-path benchmark](logic.html?native) after building the direct WebGPU logic target. CMake fetches [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) at [251db2d2](https://github.com/Zectbumo/Luaua/commit/251db2d2aa23d2097fae17ce3e958ea1bea52300) and checks its archive hash. The browser and the [standalone experiment](../../../experiments/records/README.md) share [one dependency file](../../../cmake/Luaua.cmake).

## Build and run

Follow the [logic build prerequisites](LOGIC.md#build-and-run). Run from the toolkit root.

```sh
make check-ecs
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/logic -G Ninja -DCMAKE_BUILD_TYPE=Release -DECS_LOGIC_ONLY=ON
cmake --build examples/ecs/shared/build/logic --target logic --parallel
python examples/ecs/shared/serve.py
```

Open `/examples/ecs/shared/logic.html?native` on the printed server. Add `&reverse` to reverse path order. The previous `?branch` link still works. All logic modes now load `build/logic`. Reconfigure that directory once when upgrading from the earlier builds.

For local VM development, append `-DECS_LUAUA_LOCAL_SOURCE=path/to/Luaua` to the configure command using a checkout of the feature branch. Pass `-DECS_LUAUA_LOCAL_SOURCE=` to resume using the published revision.

## Native storage

`make ecs` generates `entity.luau` from the same built-in Entity declaration as `entity.js` and `entity.wgsl`. The [browser host](logic.js) loads that [packed record module](../../layouts/README.md#luaua-packed-records) as `layouts` for native worlds. The separate `entity.luaua` class prelude belongs to the class comparison. The [script](logic.luaua) owns the CPU-only flags.

```luau
local Flags = record.define({{"live", "bool"}, {"mask", "u8"}})
local entities, flags = layouts.Entity.create(count), Flags.create(count)
```

Before allocating rows, the script uses [record reflection](../../layouts/README.md#record-reflection) to compare Entity's stride, alignment and field offsets with the generated JavaScript constants. This runs once per native world, outside the timed loop.

The [host](logic.cpp) enables `DebugLuauRecords` only for the native record worlds. It roots both arrays and independently verifies names, formats, offsets, stride and dense membership through the public C API before exposing memory to the JIT and WebGPU. At 10,000 rows WebGPU receives the 320,000-byte payload. The 20,000-byte live and mask array stays on the CPU.

The [browser JIT](update-jit.js) specializes the loaded loop after an interpreted tick. It checks which array supplies each field. The userdata loop has different bytecode. Each path must match the independent simulation reference, full packed bytes, WGSL readback and rendered pixels. The comparison assumes dense membership, exclusive access and the [supported loop shape](JIT.md#how-it-works).

## Historical results for 10,000 entities

The following measurements used the original single-allocation prototype on Luaua 0.745. The current two-array implementation uses Luaua 0.751. Rerun the page for current timings.

**Native records cut interpreted CPU tick time by 39.0% compared with the packed userdata binding.** With compilation, both representations took 11 µs and emitted identical Wasm. The native type removes per-row userdata allocation and interpreter callbacks. Those callbacks were already absent from the JIT loop.

| Path | Update | CPU tick | Tick p95 | In-frame tick | Through submit | Submit p95 | GPU pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original WAT ECS | 19 | 25 | 41.5 | 45 | 247.5 | 332.5 | 24.7 |
| Classes · interpreter | 556.5 | 619.5 | 795 | 702.5 | 875 | 1,237.5 | 24.0 |
| Classes · JIT | 61 | 90 | 124 | 192.5 | 365 | 482.5 | 25.6 |
| Packed userdata · interpreter | 865.5 | 890.5 | 1,006.5 | 915 | 1,080 | 1,352.5 | 22.7 |
| Packed userdata · JIT | 11 | 11 | 16 | 20 | 190 | 242.5 | 22.1 |
| **Native records · interpreter** | **543.5** | **543** | **652** | **570** | **735** | **967.5** | **23.4** |
| **Native records · JIT** | **11** | **11** | **18** | **20** | **225** | **302.5** | **23.7** |
| Packed WAT control | 12 | 12 | 17.5 | 20 | 225 | 295 | 24.0 |

All times are µs per 10,000 entities. Each column shows the median of six per-load statistics. Each load reports medians except for p95 and the mean of timestamped render passes. Update and CPU tick run in independent batches. CPU tick includes producing the complete renderable array. Packed representations need no separate packing pass. Percentages use the displayed medians. The page also shows paired savings measured within each round.

**CPU** — Interpreted native records beat userdata and classes on all six loads. They saved 333–386 µs versus userdata in paired rounds. Native JIT ticks took 11–13 µs, 49.4× as fast as the native interpreter by the overall medians. Packed WAT had a 12 µs median. One microsecond is the granularity of the five-call batches. The original WAT ECS also supports visibility compaction. The packed paths assume all 10,000 records are drawable.

**Browser** — Native record time through submission fell from 735 to 225 µs with compilation. Packed userdata JIT measured 190 µs through submission. Both had a 20 µs in-frame tick and identical code. The difference occurred outside simulation. The browser times include updating, uploading, encoding and submitting, and exclude presentation and waiting for completion.

**GPU** — All paths uploaded 320,000 bytes per draw and used the same shader. Render-pass timings varied from about 22 to 26 µs across paths. The native type changes how CPU memory is accessed. The WebGPU upload still happens.

**Compilation** — The two packed paths compiled 31 bytecode words into the same 249-byte Wasm module. The native path's median setup cost was 260 µs for validation, emission, compilation and linking. The first and second compilations can have different browser cache costs. Initialization, allocation, spawning, loading the compiler and the first interpreter tick are excluded. These measurements do not quantify startup or memory savings.

### Measurement and checks

Two fresh sessions of headless Chrome 159.0.8154.113 on Windows with AMD RDNA-3 hardware WebGPU each ran three loads, opening the original ECS demo first. Path order alternated across loads. Builds used WABT 1.0.41 and Emscripten 6.0.12. The [existing JIT schedule](JIT.md#reproduction-and-checks) uses 50 CPU warmups, 101 measured rounds of five calls, 20 browser warmups, 101 measured frames and 101 separately timestamped GPU passes per path. Each CSV has 808 rows, with setup metrics on round zero.

All six loads matched the independent 12-step reference, packed output, WGSL readback and rendered pixels. An additional browser check kept a row alive across allocation churn, alternated layouts at a shared field access, and exercised full-width IDs, invalid fields, duplicate names, type and bounds errors. A simulation-only check varied live and mask bytes and changed the update operation and timestep. The native interpreter and JIT agreed on every record after 60 steps.
