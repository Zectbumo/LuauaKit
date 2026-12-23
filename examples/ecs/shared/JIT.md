# Luaua bytecode to WebAssembly

The [packed record comparison](PACKED.md) uses the same compiler with a contiguous array of GPU-compatible C structs.

[Run the JIT comparison](logic.html?jit) using the [existing logic build](LOGIC.md#build-and-run). Rebuild the logic target after updating the VM host. Add `&reverse` to reverse the timing and compilation order. The seven-way comparison is still available at [logic.html](logic.html).

## Results for 10,000 entities

Compiling the cached-table update cut its time from **375.5 to 129.5 µs** (65.5%). Compiling the experimental class update cut its time from **440.5 to 55 µs** (87.5%). Both include resolving and checking the fields needed by the compiled loop.

| Path | Loop only | Update | Standalone pack | Full CPU tick | Tick p95 | Through submit | Submit p95 | GPU pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WAT | 18 | 18 | 21 | 24 | 31 | 190 | 280 | 21.1 |
| Cached tables · VM | 379 | 375.5 | 136 | 511 | 551.5 | 705 | 880 | 20.1 |
| Cached tables · JIT | 27 | 129.5 | 136.5 | 164 | 194.5 | 380 | 482.5 | 19.8 |
| Classes · VM | 441.5 | 440.5 | 62 | 500.5 | 567.5 | 662.5 | 755 | 21.7 |
| Classes · JIT | 19 | 55 | 62 | 81 | 103.5 | 237.5 | 307.5 | 22.7 |

Times are µs per 10,000 entities. Each entry is the median of six per-load statistics. Each load uses medians except for p95 columns and the arithmetic mean of timestamped GPU passes. Percentages use the displayed medians. The page also shows savings calculated by subtracting each matched pair of rounds before taking the median.

**CPU** — The generated class loop took 19 µs with addresses already resolved. Separate probes measured 35 µs for field resolution and 26 µs for WAT writes. The complete class tick took 80–81 µs across the six loads, a 6.18× improvement over interpreted classes. The cached-table JIT took 163–165 µs, 3.12× as fast as its interpreter. Its field resolution alone cost 102 µs.

**Browser** — Median time from entering the renderer through queue submission fell 46.1% for tables and 64.2% for classes. This includes the update, packing, upload and draw submission. It excludes presentation and waiting for GPU completion.

**GPU** — All paths upload 320,000 bytes and draw 10,000 instances using the same direct WebGPU pipeline. The GPU timings come from a separate series. The CPU changes left the shader and draw workload unchanged.

**Startup** — Each loaded update had 31 bytecode words and emitted 275 Wasm bytes. On each page the first compilation took a median 567.5 µs including validation, emission, browser compilation and instantiation. The second took 312.5 µs. The two variants can benefit from browser caching of identical Wasm. These measurements exclude downloads, Luaua VM creation, source compilation, spawning, the initial interpreted tick, loading the JS compiler and first execution of the new module.

## How it works

1. The [Luaua source](logic.luaua) initializes the same seeded world as the interpreter comparison. The JIT path runs its first tick in the interpreter. Luaua's optimizer has inlined the simulation into the zero-argument update closure.
2. The [VM host](logic.cpp) checks the sandboxed closure, captures and row layout. It exposes the loaded function's instructions, numeric constants, field names and captures to the [browser compiler](update-jit.js). The compiler specializes the numeric loop to the captured entity count and translates the register operations to Wasm at runtime.
3. The emitted module imports the same linear memory as Luaua. It reads the live flag and mask, runs the conditional branches, and performs vector arithmetic as three f32 lanes with separate rounding. It writes the existing position values in place. There are no per-entity calls out to JS or the VM.
4. The JIT refreshes field addresses once per update. The compiled loop cannot allocate, resize a table or change its shape. The [WAT packer](table-pack.wat) can therefore use the same addresses immediately afterward. Interpreter paths resolve addresses after the update. Standalone pack timings always include a fresh lookup. Adding Update and Standalone pack would double-count the JIT lookup.

This is an opt-in compiler for one trusted ECS loop shape on the pinned Luaua VM. It supports a zero-based unit-step loop, direct row and field reads, live and integer mask tests, constant vector scaling, vector addition or subtraction, and a position store. It assumes the world stays under the compiled loop's exclusive control after binding. Unsupported bytecode or layouts fail the benchmark. There is no automatic tiering, deoptimization, arbitrary script execution in compiled code or change to Luaua's native JIT.

## Reproduction and checks

Two fresh sessions of headless Chrome 159.0.8154.113 on Windows with AMD RDNA-3 hardware WebGPU ran three loads each. Each session opened the original ECS demo first. The benchmark used the isolated server, Emscripten 6.0.12 and WABT 1.0.41. The five paths use the same [CPU and rendering schedule](LOGIC.md#reading-the-results) as the seven-way benchmark, rotating path and phase order. CPU measurements use 50 warmups and 101 rounds of five calls. Browser submission uses 20 warmups and 101 rounds. Each path has 101 timestamped GPU passes.

The independent loop probe advances all worlds equally. For the JIT it resolves addresses before timing five updates. All advertised Update and Combined results pay for field resolution on every compiled call. Each CSV contains 505 rows. Setup fields occur once per compiled world on round zero.

All six runs matched the independent 12-step reference, packed bytes, WGSL readback and rendered pixels. A separate browser check varied live flags and masks, then changed addition to subtraction and the timestep to 1/37. The generated module changed and matched the interpreter's raw positions and 5,333 visible records for both representations. An unsupported health write was rejected.
