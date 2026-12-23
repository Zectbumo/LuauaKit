# GPU-compatible records in Luaua

See [native VM records](NATIVE.md) for the follow-up comparison using a new Luaua value type.

[Run the packed benchmark](logic.html?packed) after the [logic build](LOGIC.md#build-and-run). Rebuild both the optional WAT modules and the Emscripten logic target when updating an existing checkout. Add `&reverse` to reverse the order. The [original JIT comparison](logic.html?jit) and [seven-way comparison](logic.html) remain available.

## Results for 10,000 entities

The packed JIT took **11 µs per complete CPU tick** in each of six page loads. This was 88.0% less time than the class JIT and 56.0% less than the original fused WAT ECS. A handwritten WAT loop using the same packed records took 12 µs. The one-microsecond difference is at the resolution of the batched timer.

| Representation and execution | Update | Separate pack | CPU tick | Tick p95 | In-frame tick | Through submit | Submit p95 | GPU pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original WAT ECS | 19 | 22 | 25 | 38 | 45 | 235 | 315 | 27.6 |
| Luaua classes · interpreter | 527.5 | 68 | 595.5 | 755 | 662.5 | 832.5 | 1,107.5 | 22.7 |
| Luaua classes · JIT | 59.5 | 69 | 91.5 | 126.5 | 177.5 | 335 | 447.5 | 27.6 |
| Packed records · interpreter | 857 | — | 864.5 | 1,005 | 905 | 1,067.5 | 1,315 | 26.3 |
| **Packed records · JIT** | **11** | **—** | **11** | **16** | **20** | **212.5** | **280** | **23.4** |
| Packed records · WAT | 12 | — | 12 | 16 | 20 | 205 | 292.5 | 24.7 |

All timings are in µs. Each entry is the median of six per-load results. Each load reports medians except for the indicated p95 columns and the mean GPU pass time. The comparison uses baselines from the same runs. The CPU phases are timed independently. A dash means there is no pack pass.

**CPU** — The original WAT path updates component arrays and writes a second, compacted array. The class JIT resolves field addresses and then packs output. The packed JIT updates only the position lanes of the existing output. Separate class JIT probes measured 36.5 µs for address resolution and 27.5 µs for WAT writes. Both costs disappear from the packed path. Without compilation, the tagged record views took 45.2% longer per tick than interpreted classes on this workload.

**Browser** — Time through submission fell 36.6% versus the class JIT and 9.6% versus the original WAT ECS. The paired median difference through submission between packed WAT and packed JIT was zero. The browser times include one update, upload, command encoding and submission. They exclude waiting for the GPU and presentation.

**GPU** — The same direct WebGPU renderer draws 10,000 instances on all paths. The timestamped render passes varied across runs. The improvement was on the CPU.

**Startup** — The same 31-word Luaua update produced 249 Wasm bytes for packed records and 275 for classes. Median one-time validation, generation, compilation and linking for the packed path took 347.5 µs. These timings exclude VM initialization, spawning, the interpreter warmup tick, fetching the JS compiler and first execution of the new module.

### Measurement and validation

Two fresh sessions of headless Chrome 159.0.8154.113 on Windows with AMD RDNA-3 hardware WebGPU ran three comparisons each, opening the original ECS example first. The order alternated across loads. The benchmark used the isolated server, WABT 1.0.41 and Emscripten 6.0.12. All six paths ran on each page. CPU batches use 50 warmup rounds and 101 measured rounds with five calls per phase. The browser uses 20 warmups and 101 measured frames, then 101 separate timestamped GPU passes per path. The CSV contains 606 rows per page load, with setup metrics recorded in round zero.

All six comparisons matched the independent 12-step reference, packed bytes, WGSL readback and rendered pixels. Separate browser checks exercised high-bit IDs, health and velocity writes, mismatched layout rejection and invalid membership or ordering. In simulation-only checks with altered live and mask bytes, the JIT matched all 10,000 interpreted records after 60 steps, including a changed timestep and subtraction in place of addition.

## How it works

The [Luaua simulation](logic.luaua) creates a tagged view per entity. Each view holds a zero-based index into a single [C++ array](packed.h) owned by its Wasm instance. The same update function runs against Luaua classes and record views.

```lua
local e = entities[i]
if e.live and bit32.band(e.mask, 3) == 3 then
  local p, v = e.p, e.v
  e.p = p + v * dt
end
```

The C++ struct uses the public Entity layout. Binding checks its size, alignment and all four field offsets against the generated JavaScript constants before the first draw.

| Luaua | WGSL | Byte offset | Storage |
| --- | --- | ---: | --- |
| `e.p` | `position` | 0 | three f32 lanes |
| `e.hp` | `health` | 12 | f32 |
| `e.v` | `velocity` | 16 | three f32 lanes |
| `e.id` | `id` | 28 | u32 combining generation and slot |

For 10,000 rows the record payload is 320,000 bytes with a 32-byte stride and 16-byte alignment. A separate 20,000 bytes store live flags and component masks. The VM also owns the table and userdata views. The [renderer](../gpu.js) uploads the record array with one `queue.writeBuffer` call. There is no intermediate CPU output buffer or field address array for records. WebGPU still copies the bytes into a GPU buffer.

The interpreter uses Luaua's registered direct field getters for the four hot reads and a C setter for position writes. The [bytecode compiler](update-jit.js) specializes the loaded update to two pointer parameters. It advances 32 bytes through the record array and two bytes through the flags. Both branches and the separate f32 multiply and add come from the bytecode. Only position changes during the timed simulation. The [handwritten packed WAT control](table-pack.wat) runs over the same layout and flags in an independently seeded world.

### Scope

This is a binding to the pinned VM's tagged userdata API. It adds no syntax to Luaua. The script can write position, velocity and health through the views. The JIT still supports the [narrow update loop](JIT.md#how-it-works) with a position store. The host checks the fixed row order once, freezes the index table and rejects incomplete or inactive records. IDs and membership remain fixed. A world with holes would need a dense active set or separate visibility handling to upload only renderable rows.
