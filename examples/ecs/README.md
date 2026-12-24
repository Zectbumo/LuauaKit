# A bounded ECS in WAT

The example moves up to 16,384 entities. Each slot owns independent Position, Velocity and Health components. Only complete entities become GPU records. The generator has no knowledge of slots, membership or motion.

## Run

From the repository root, use the [toolkit build instructions](../../README.md#build-and-verify-the-toolkit).

```sh
make clean
make check-ecs
wasm-interp examples/ecs/check.wasm   # rerun just the WAT acceptance scenario
```

Serve the repository root in a secure browser context. Open [the layout regression](../../index.html) and [the ECS page](index.html). The ECS page runs the supplied JS contract, replay, benchmark and GPU checks automatically. **Run again** benchmarks fresh instances. **Pause** stops drawing and stepping the live world. Reduced-motion preferences start it paused.

The WAT scenario runs as the test module's start function so a trap fails `make check-ecs`. It checks empty and full worlds, exhaustion, invalid IDs, free-list reuse through generation retirement, component filters, order and the output boundaries. A full pack ends at the last byte of memory. Guards immediately before the output and after the 10,000-record prefix detect stray writes. No GPU or JS runtime is required for this scenario.

For a direct WebGPU comparison of WAT, Luaua calling WAT, Luaua buffers, tables, cached slots and experimental classes, see the [game logic benchmark](shared/LOGIC.md). The [packed record benchmark](shared/PACKED.md) compares the class JIT, packed JIT and handwritten WAT. For a paired browser comparison with a Luaua VM and SDL_GPU, see the [shared memory benchmark](shared/README.md). The standalone demo below keeps its own memory.

## Memory and ownership

Each Wasm instance owns one fixed 17-page memory (1,114,112 bytes). All ranges are half-open. The host may read the packed prefix. The simulation owns the rest of memory.

| Byte range in hex | Contents | Per slot |
| --- | --- | --- |
| `00000–30000` | Position X, Y, Z, one 64 KiB page per axis | 3 × f32 |
| `30000–60000` | Velocity X, Y, Z, one page per axis | 3 × f32 |
| `60000–70000` | Health | f32 |
| `70000–78000` | Generation | u16 |
| `78000–80000` | Next free slot | u16 |
| `80000–84000` | Live flag | u8 |
| `84000–88000` | Component mask | u8 |
| `88000–90000` | Reserved padding | — |
| `90000–110000` | Packed output, 524,288 bytes | Up to 16,384 records |

`world.wat` keeps the free-list head and the first unused slot in globals. Allocation pops a recycled slot first, then uses untouched slots in ascending order. The free list ends at `0xffff`. Destruction clears the live flag and membership. The next occupant has a new generation and no components. Destroying a generation-`0xffff` entity retires the slot permanently.

## Host interface

- `create()` returns an opaque handle or zero on exhaustion. The low 16 bits hold the slot, the upper 16 hold a generation starting at one. Treat returned handles as unsigned with `>>> 0` in JS. Handles belong to one instance.
- `destroy(id)`, `set_position(id,x,y,z)`, `set_velocity(id,x,y,z)` and `set_health(id,h)` return 1 on success or 0 for an invalid, dead or stale ID. Setters add or replace a component.
- `has(id,bits)` requires every requested bit. Position is 1, Velocity is 2 and Health is 4. `remove(id,bits)` removes all requested components only when present. Both reject zero and unknown masks.
- `populate(seed)` initializes 10,000 complete entities in a fresh instance and returns the count. A second call returns zero. Instantiate another world to restart.
- `tick(dt)` and `tick_fused(dt)` export the same function. One ascending scan moves live slots with Position and Velocity, using an f32 multiplication and a separate f32 addition per axis. It keeps the updated coordinates and velocities in locals and immediately packs the slot if Health is present.
- `tick_two_pass(dt)` is the original benchmark baseline. It calls `update(dt)` and then `pack()` inside Wasm. Both ticks return the packed count in one JS-to-Wasm call. The individual phase exports remain available for isolated timings.
- `output_ptr()` returns a stable 16-byte-aligned start address. Only the first `count × Entity.stride` bytes are current. A pack overwrites this prefix. Older bytes beyond it are unspecified.

Edit [entity.luau](../../entity.luau) to define the shared payload. The [Luaua generator](../../layout.luau) reflects the factory to emit JavaScript offsets, a WGSL struct and internal WAT stores. The public record retains position at byte 0, health at 12, velocity at 16 and the full unsigned handle at 28, with stride 32.

The [macro processor](../macros/README.md) expands `standalone.wat`, `stores.wat`, `world.wat`, [kernels.watm](kernels.watm) and `workload.wat` in that order. The update and pack passes share the `scan` loop. Both packing paths use `finish_record` and the reflected stores and stride.

Run `make ecs` to inspect `ecs.expanded.wat` and `ecs.map` here. With Emscripten activated, run `make macros-web` for the [source explorer](../macros/index.html?ecs). It shows how each generated line maps back to these inputs. Macro expansion runs at build time. The live simulation loads only the assembled ECS binary and its usual browser assets.

```js
// Cache these once after instantiation. The memory cannot grow.
const ptr = w.output_ptr() >>> 0;
const memory = w.memory.buffer;

// Each frame crosses into Wasm once.
const count = w.tick(1 / 60);
if (count) device.queue.writeBuffer(storage, 0, memory, ptr, count * Entity.stride);
```

The live page renders all records with one instanced WebGPU draw. `flow.wgsl` wraps unit coordinates and bends them into two streams for display. The positions in Wasm advance linearly. GPU readback occurs only during validation. If the browser has no adapter, the page reports **Skipped** for WebGPU and still runs the CPU checks.

## Correctness and timing

The browser passes `0x12345678` to the 32-bit linear congruential generator in `workload.wat`. It runs two fresh worlds for 12 ticks at a fixed 1/60 second per tick and compares all 320,000 bytes against a little-endian JS reference using `Math.fround` and against the second run. The separate high-ID case reaches `0xffff0000` and `0x80000001` through real slot reuse and checks 16 independent words. A WGSL compute pass reads all four fields from both fixtures and returns their raw words.

The paired check compares counts and all packed bytes after each of 12 ticks. It saves both outputs for WGSL readback, then removes components, destroys and reuses a slot and compares the entire linear memories. This catches divergence in entities omitted from the packed output.

For each operation, `bench.js` warms up 500 calls, then collects 101 samples of 100 calls each with `performance.now()`. Each sample is elapsed time divided by 100. The two ticks run on separate, identically seeded worlds and alternate which goes first each sample. Their outputs must match each other and the separately timed phases after 10,600 steps. The table shows nearest-rank percentiles of the batch means in microseconds per call, including the JS call into Wasm. Setup, validation, upload, rendering and GPU execution are excluded. Individual frame latency can vary more than these batch means.

## Recorded run

Chrome 159 on Windows, AMD Ryzen 9 7950X, 10,000 complete entities. The first run preceded rendering. Four more used **Run again** with rendering paused. Each entry is p50 / p95 in µs per call.

| Operation | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Update | 13 / 15 | 13 / 18 | 13 / 19 | 13 / 15 | 13 / 19 |
| Pack | 17 / 19 | 17 / 22 | 17 / 25 | 17 / 21 | 17 / 24 |
| Two-pass tick | 30 / 38 | 29 / 43 | 29 / 44 | 29 / 37 | 29 / 44 |
| Fused tick | 21 / 24 | 20 / 33 | 21 / 34 | 21 / 25 | 21 / 34 |

The fused pass won at both percentiles in every run, so it is the live default. Taking the median of the five p50 values, the CPU cost fell from 29 to 21 µs per tick (28%). The corresponding p95 fell from 43 to 33 µs (23%). These results apply to a dense population with all components present.

- **CPU and build** — Clean, no-change and parallel checks passed with GNU Make 4.3 and bmake 20200710 on Linux using WABT 1.0.41. All generated files matched across builds. Keeping both implementations grew the module from 1,360 to 1,611 bytes. The preceding two-pass version also passed under OpenBSD 8.0 amd64 in QEMU.
- **Browser** — The original layout regression, supplied contract, reference replay, paired simulation and high-ID checks passed.
- **WebGPU** — Chrome reported an AMD RDNA-3 hardware adapter. The original two records, the high-ID ECS pair and all 320,000 bytes from each implementation passed readback. The live renderer used one JS-to-Wasm call, one upload and one draw per frame. GPU execution time was not measured.
