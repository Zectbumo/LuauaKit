# Luaua, WAT and SDL3 in one browser memory

To compare seven ways of running the simulation with direct WebGPU and no SDL dependency, see the [game logic benchmark](LOGIC.md). The [bytecode JIT comparison](JIT.md) compiles the Luaua update into Wasm in the browser. The [packed record benchmark](PACKED.md) uses C structs as the simulation and upload array. The [native record prototype](NATIVE.md) adds a Luaua VM type and compares it with the userdata implementation.

The browser and [standalone x64 experiment](../../../experiments/records/README.md) use the same [Luaua dependency](../../../cmake/Luaua.cmake). The [native records page](NATIVE.md#build-and-run) shares the direct WebGPU logic build and also supports a local checkout.

The browser benchmark runs four independently seeded worlds with the same [fused WAT kernel](../kernels.watm) and [WGSL shader](../flow.wgsl). Each path processes 10,000 entities, uploads 320,000 bytes once and issues one instanced draw into a 1880 × 590 canvas.

| Simulation | [Direct WebGPU](../gpu.js) | [SDL_GPU WebGPU](runtime.cpp) |
| --- | --- | --- |
| WAT | Original standalone module and output | SDL-allocated world with a fixed timestep |
| Luaua + WAT | Luaua buffer and a persistent output passed to `queue.writeBuffer` | Luaua buffer and direct packing into the SDL upload mapping |

The two SDL paths differ in world allocation and the per-tick script. The WAT-only SDL world makes no Luaua calls. Both direct paths use the existing JS renderer. Adding Luaua to the direct baseline also changes memory ownership and the WAT entry point. All four run in the same page, so the benchmark excludes startup and bundle costs.

## Build and run

Run from the repository root with the [toolkit prerequisites](../../../README.md), an activated Emscripten SDK, CMake 3.28 or newer and Ninja. CMake fetches the pinned [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) commit [281fa071](https://github.com/Zectbumo/Luaua/commit/281fa07148d96a8cccb441e034ad1b4d4f86c72f) and [SDL development revision](https://github.com/libsdl-org/SDL/tree/5bd067cf1f16f27db721d142d2fbb6fbcde85c78) and checks the archives. Emscripten supplies the Emdawnwebgpu port. The first build needs network access.

```sh
make check-ecs
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/web -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build examples/ecs/shared/build/web --target runtime --parallel
python examples/ecs/shared/serve.py
```

Open the address printed by the Python 3 server and keep the page in the foreground. **Run again** reloads the page with fresh instances and devices. Stop the server with Ctrl+C. The server only serves the benchmark and its linked examples. Its isolation headers improve timer resolution. A regular secure static server can also serve [the benchmark](index.html) from the repository root with JavaScript and Wasm MIME types.

After WAT changes, run `make ecs`. After C++ changes, rerun the CMake build command. Luaua source is compiled in the browser. The ignored `build/web` directory contains the dependencies and the two runtime assets, `runtime.js` and `runtime.wasm`. The standalone ECS and toolkit builds do not require Emscripten.

## Compare stock and patched SDL

Build stock in `build/web` as above. Use the same SDK and Release configuration for the comparison builds. The browser checks each runtime's embedded build label against the folder it loaded.

### Your local SDL checkout

Run these commands from the toolkit root. Replace `../SDL` with the root of your SDL working tree. For a comparison that isolates your edits, start at the stock revision `5bd067cf1f16f27db721d142d2fbb6fbcde85c78`. Other revisions can include unrelated changes or incompatible experimental APIs.

```sh
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/local -G Ninja -DCMAKE_BUILD_TYPE=Release "-DECS_SDL_LOCAL_SOURCE=../SDL"
cmake --build examples/ecs/shared/build/local --target runtime --parallel
python examples/ecs/shared/serve.py
```

Choose **Local checkout** or open [the local comparison](index.html?compare=local). The local build compiles the working tree directly, including uncommitted edits. It never applies the example patches. The stock build continues to use the pinned archive. The local path stays in the ignored build tree. The server exposes only the runtime JS and Wasm from that tree.

Leave the server running. After each edit, rebuild only the local target in a second terminal and select **Run again**.

```sh
cmake --build examples/ecs/shared/build/local --target runtime --parallel
```

The page shows the first 12 SHA-256 digits for each build's `src/gpu/webgpu/SDL_gpu_webgpu.c`. They identify the bytes of this file only. A header edit can change the build without changing this fingerprint. The local CSV filename includes the fingerprint and its rows use `localWat` and `localScript`. Save repeated downloads for the same build together, then aggregate them with the command below. Positive **Saved** values in this summary mean local was faster.

```sh
python examples/ecs/shared/summarize_views.py --local "examples/ecs/shared/build/ecs-stages-local-*.csv"
```

For the swapchain experiment, compare **Acquire texture and view** first. **Control total** includes uploads and runs with the stage clocks disabled. Alternate `?compare=local` and `?compare=local&reverse` to vary SDL device creation order.

### Bundled experiments

The two optional experiments below use Git to apply patches to separate extractions of the pinned SDL archive. CMake rejects using either patch option with a local source path.

### Swapchain view only

```sh
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/view -G Ninja -DCMAKE_BUILD_TYPE=Release -DECS_SDL_VIEW_ONLY=ON
cmake --build examples/ecs/shared/build/view --target runtime --parallel
python examples/ecs/shared/serve.py
```

Choose **Swapchain view only** or open [the view comparison](index.html?compare=view). This applies [0001](0001-surface-view.patch) alone. Both SDL devices retain stock queue retirement and fence handling. The CSV labels this build `viewWat` and `viewScript`. See the [local measurement notes](VIEW_RESULTS.md) for the results and scope.

### Both patches

This adds [0002](0002-queue-retirement.patch) to the view experiment. Leave `ECS_SDL_VIEW_ONLY` off in this build.

```sh
emcmake cmake -S examples/ecs/shared -B examples/ecs/shared/build/patched -G Ninja -DCMAKE_BUILD_TYPE=Release -DECS_SDL_PATCHED=ON
cmake --build examples/ecs/shared/build/patched --target runtime --parallel
python examples/ecs/shared/serve.py
```

Choose **Both patches** or open [the combined comparison](index.html?compare). Its CSV uses `patchedWat` and `patchedScript`.

### Reading the comparisons

For any comparison, append `&reverse` to initialize the comparison SDL device first. Each animation frame runs direct WebGPU, stock SDL and the selected SDL build in rotating order. Each SDL instance has its own canvas, device and linear memory. Within each instance, WAT, Luaua and SDL still share the same memory. Both builds run the same benchmark code. The [combined experiment notes](UPSTREAM.md) explain the changes and limitations.

The stage table switches to the selected build minus stock, still trimming by total paired difference. Negative values indicate savings. The CSV includes all 606 rows, including direct WebGPU. After timing, the page queues three more command buffers with explicit fences on each build, waits for any and then all, queries and releases them, waits for idle, verifies the returned texture dimensions at half size and draws again at the original size for pixel comparison.

## What is shared

- The host creates one fixed 64 MiB, single-threaded `WebAssembly.Memory`. Emscripten imports it for the Luaua VM, SDL and the C++ bindings. The independently assembled [WAT variant](import.wat) imports that same object and the world address. The original ECS still owns its 17 pages.
- Each scripted path has its own VM. [world.luaua](world.luaua) creates a nine-page buffer. The host keeps it and its callback on the VM stack, forces a collection and obtains the payload address using `lua_tobuffer`. The component and slot offsets are relative to that address. Each callback reads the first position written by WAT and writes the next timestep to reserved space at offset `0x88000`. The replay checks both directions.
- The three imported worlds use separate persistent allocations for CPU timing. For SDL rendering the host passes the current transfer mapping to WAT instead. The same fused loop advances and packs directly into that mapping. The host unmaps before upload. There is no intermediate application copy of the packed array. WebGPU still transfers data to the GPU.
- This prototype trusts the WAT module with the whole heap. Only call `step(dst, bytes)` with a live, non-overlapping output allocation. The capacity check rejects short destinations. There is no worker sharing or hot reload in this example.

## How to read the four-way comparison

- **CPU** — Each world runs 500 warmup ticks followed by 101 batches of 100 ticks in rotating order. The isolated callback benchmark times 101 batches of 1,000 calls to the Luaua binding without advancing WAT. It measures a small, warm callback that reads one position and supplies the timestep.
- **Browser** — One round uses two control frames and two frames with stage probes. Each frame runs both renderers at the same simulation step and with the same script setting. The upper timing table uses control frames. The page alternates which setting runs first and reverses renderer order independently. After 20 warmup rounds it records 101 samples per path. The in-frame tick includes the callback where applicable. Subtracting it from elapsed time through submission leaves mapping, upload, encoding, bridge calls, submission and any swapchain wait. Each reported paired difference subtracts times within the same round before taking the median. It can differ from subtraction of the displayed medians.
- **GPU** — A separate 101-round run uses independent query slots per path. The GPU means include zero-length intervals from timestamp quantization. The page checks the generated bytes against the standalone simulation, validates WGSL reads of all four CPU outputs and compares SDL mapped bytes and rendered pixels for both pairs outside the timers.

## Host rendering stages

The [stage profiler](profile.js) measures elapsed host time from draw entry through submission, subtracting the simulation tick from each sample. Browser timestamps in the [direct renderer](../gpu.js) and Emscripten timestamps in [the SDL host](runtime.cpp) share the browser clock. The SDL probes write into a fixed array in linear memory. JavaScript reads the marks after the asynchronous call returns. The control runs the same binary with the stage clocks disabled. Control and profiled draws alternate which goes first and use the same renderer order within a round.

The build uses linker wrappers around five calls in the pinned SDL WebGPU backend. They forward calls without modifying SDL sources, adding fences or forcing synchronization. These boundaries matter when comparing APIs.

- **Acquisition** includes polling existing completion fences inside `wgpuInstanceWaitAny`, then other work before `wgpuSurfaceGetCurrentTexture` such as retiring resources, checking the surface and any retry delays. The texture and view interval starts at that call. It ends when SDL returns the swapchain texture. The direct equivalent includes `getCurrentTexture().createView()`.
- **Upload** covers the SDL copy pass or the direct `queue.writeBuffer` call. The SDL mapping and unmapping interval excludes the WAT tick. It includes the surrounding JS call overhead.
- **Binding** includes deferred work inside SDL's draw function up to the call to `wgpuRenderPassEncoderDraw`. The next interval measures draw encoding. GPU execution has its own timestamp run.
- **Submission** splits at the return from `wgpuQueueSubmit`, then at the return from `wgpuQueueOnSubmittedWorkDone`. The second interval includes allocating and registering a completion fence. The notification itself arrives later. Remaining time inside SDL submission is cleanup. The host interval captures JS entry, return and async continuation overhead around the timed calls. It's an aggregate, so it cannot isolate Asyncify alone.

The page checks every stage is nonnegative and all stages sum to the elapsed rendering time. Each pair gets ranked by SDL minus direct elapsed time excluding the tick. The stage table drops the ten highest and ten lowest differences and uses the same 81 pairs for every stage. Control totals use their own ranking. This preserves additivity before rounding. **Download CSV** exports all 404 path samples including the controls. Match rows by `round` and script setting. `first` is 1 for the renderer submitted first. Small intervals can round to zero on the browser clock. Use the isolated server and repeat runs to assess variability.

### Measured host overhead

Five consecutive page loads followed the standalone ECS page in headless Chrome 159 on Windows with hardware WebGPU (AMD RDNA-3), cross-origin isolation, WABT 1.0.41 and Emscripten 6.0.12. Values below are the arithmetic means of the five trimmed differences in microseconds, excluding the simulation tick. The CSV from each run supplied 101 paired samples per script setting. Ties are resolved in round order at CSV precision. Rounded rows can differ slightly from totals.

| Stage | SDL minus direct, WAT | SDL minus direct, Luaua + WAT |
| --- | ---: | ---: |
| Map and unmap | +3.90 | +3.30 |
| Acquire command encoder | +2.38 | +2.12 |
| Poll completion fences | +1.62 | +1.72 |
| Other pre-acquire work | +6.01 | +5.81 |
| Acquire texture and view | +9.19 | +7.93 |
| Upload records | −3.73 | −1.65 |
| Begin render pass | +4.49 | +4.07 |
| Bind pipeline and storage | +5.96 | +6.04 |
| Encode draw | +0.15 | +0.57 |
| End render pass | +0.89 | +0.56 |
| Finish and queue submit | +3.42 | +3.36 |
| Register completion fence | +7.28 | +6.95 |
| Post-submit cleanup | +1.19 | +1.28 |
| Host calls and return | +4.49 | +4.15 |
| **Profiled difference** | **+47.25** | **+46.20** |
| **Control difference** | **+46.22** | **+44.83** |

With Luaua enabled the control averaged 207.4 µs direct and 252.2 µs through SDL. Probing increased the observed gap by 1.4 µs on average. Individual profiled gaps ranged from 40.3 to 56.5 µs. These are estimates for the particular browser, adapter and workload. Sub-microsecond averages reflect many clock readings rounded to 5 µs.

The largest group was acquisition at 15.5 µs including fence polling and pre-acquire work. Submission and cleanup added 11.6 µs, of which 7.0 µs was registering the completion fence. Render-pass commands added 11.2 µs. Uploading records took the most absolute time on both paths but explained little of the gap. Upload cost was sensitive to the session. In a separate fresh-browser run before the five-load series, a slow standalone direct upload reversed the WAT-only result. Inspect the upload row alongside totals when comparing sessions.

## Combined SDL patch measurements

Two fresh headless Chrome 159.0.8154.113 sessions on Windows each loaded the standalone ECS page and then ran six comparisons, alternating SDL device initialization order. Hardware WebGPU reported AMD RDNA-3. The build used Emscripten 6.0.12, Asyncify, WABT 1.0.41 and the isolated server. All 12 loads passed the CPU, WGSL, mapped-byte, pixel and explicit fence checks. The subsequent resize check also passed in a separate validation run.

These host intervals are in µs, averaged across the 12 per-load trimmed means. Each row uses the same retained 81 profiled rounds per load and simulation, ranked by patched minus stock elapsed time excluding the tick. The acquisition subtotal includes the first three rows.

| Host interval | Stock WAT | Patched WAT | Stock Luaua + WAT | Patched Luaua + WAT |
| --- | ---: | ---: | ---: | ---: |
| Texture and view | 15.73 | 8.64 | 15.59 | 8.81 |
| Completion polling | 1.69 | 0.00 | 1.77 | 0.00 |
| Other pre-acquire work | 5.48 | 4.74 | 5.36 | 4.72 |
| **Acquisition subtotal** | **22.89** | **13.38** | **22.72** | **13.53** |
| Completion registration | 6.40 | 6.33 | 6.57 | 6.54 |
| Host rendering excluding upload and tick | 75.43 | 67.15 | 75.61 | 65.97 |

Acquisition improved in every load, by 8.2–10.7 µs with WAT and 7.0–12.2 µs with Luaua. The scripted mean saving of 9.19 µs is about a fifth of the earlier 44.83 µs control gap. Timing stops at submission. Work performed by later callbacks falls outside this interval. A zero poll time means no measurable time in the wrapped wait call. Registration cost barely changed.

### Including uploads

The table uses medians across 12 loads because uploads varied considerably. Within each load the control keeps the middle 81 of 101 rounds ranked by patched minus stock excluding the tick. Direct, stock and patched times come from those same rounds. Each column summarizes paired differences independently, so subtracting the first two columns need not reproduce the third.

| Simulation | Stock minus direct | Patched minus direct | Stock minus patched | Faster loads |
| --- | ---: | ---: | ---: | ---: |
| WAT | 47.8 µs | 33.6 µs | 10.9 µs | 10/12 |
| Luaua + WAT | 39.1 µs | 33.2 µs | 4.0 µs | 8/12 |

The fifth load in each session had unusually fast patched uploads. The scripted upload stage alone contributed 75.8 and 90.1 µs of savings. Both loads are included. The control savings spanned −3.5 to +99.3 µs with WAT and −13.1 to +99.8 µs with Luaua. The more stable acquisition improvement is the strongest evidence for these patches. The two patches were tested together. The stage timings do not isolate each individual edit.

**CPU** — Median batched tick times for stock and patched were 26.15 and 25.95 µs with WAT, 26.45 and 26.50 µs with Luaua. The patches only change rendering.

**GPU** — Each load separately measured 101 render passes per path. Median pass means for direct, stock and patched were 20.1, 22.4 and 21.4 µs with WAT and 22.4, 22.4 and 21.1 µs with Luaua. The timestamps are quantized. These results do not establish a GPU speedup.

## Earlier four-way results

Five consecutive page loads in headless Chrome 159 on Windows with cross-origin isolation and hardware WebGPU (AMD RDNA-3 reported by the browser). WABT 1.0.41 and Emscripten 6.0.12 built the modules. Each entry is the median of five run statistics, in microseconds. The in-frame columns show separately calculated p50s, so their sum can differ from the p50 of total elapsed time.

| Path | Batched tick p50 / p95 | Through submit p50 / p95 | In-frame tick | Rest of frame through submit | GPU pass mean |
| --- | ---: | ---: | ---: | ---: | ---: |
| WAT → direct | 24.8 / 26.3 | 235 / 420 | 40 | 195 | 24.0 |
| Luaua + WAT → direct | 26.5 / 28.6 | 240 / 410 | 45 | 195 | 24.0 |
| WAT → SDL | 26.1 / 27.6 | 280 / 525 | 40 | 240 | 20.1 |
| Luaua + WAT → SDL | 26.2 / 28.8 | 285 / 490 | 45 | 240 | 20.1 |

The SDL path retained the gap with Luaua disabled. The isolated callback took a median of 0.215 µs. GPU means varied in both directions across runs. This points to the host rendering path, which includes the JS/Emscripten bridge, SDL transfer and command handling, WebGPU calls and possible swapchain waits. No individual call was isolated. The workload contains one small script callback per tick and excludes page startup, GPU completion waits after submission and presentation.

The table below uses within-round differences. Positive values mean SDL took longer than direct WebGPU. Each column shows the median across 101 rounds, in microseconds.

| Run | WAT through submit | Scripted through submit | WAT excluding tick | Scripted excluding tick |
| --- | ---: | ---: | ---: | ---: |
| 1 | +65 | +50 | +65 | +50 |
| 2 | +50 | +50 | +45 | +50 |
| 3 | +50 | +55 | +45 | +50 |
| 4 | +45 | +45 | +45 | +50 |
| 5 | +40 | +45 | +35 | +40 |
| **Median** | **+50** | **+50** | **+45** | **+50** |

All five loads passed the CPU reference, cross-world comparisons, WGSL readback and pixel checks. The direct and SDL renderers request separate WebGPU devices. The browser controls adapter selection. Use the four-way measurements for attribution because the original comparison below used a different frame schedule.

## Original two-path comparison

Five consecutive page loads in headless Chrome 159 on Windows with hardware WebGPU (AMD RDNA-3 reported by the browser), cross-origin isolation, WABT 1.0.41 and Emscripten 6.0.12. SDL uses its experimental WebGPU driver with Asyncify. The renderers request separate devices. The browser controls physical adapter selection.

All values are microseconds. The first four columns of measurements show p50 / p95. The GPU columns show arithmetic means.

| Run | Direct tick | Shared tick | Direct through submit | Shared through submit | Direct GPU | SDL GPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 25.0 / 47.2 | 27.5 / 51.1 | 235 / 350 | 285 / 435 | 14.3 | 20.1 |
| 2 | 25.1 / 26.1 | 27.0 / 28.1 | 235 / 400 | 280 / 460 | 17.5 | 24.0 |
| 3 | 24.3 / 26.6 | 25.8 / 28.8 | 230 / 375 | 275 / 435 | 22.7 | 19.5 |
| 4 | 24.3 / 25.9 | 25.4 / 26.9 | 230 / 395 | 275 / 435 | 21.4 | 18.8 |
| 5 | 25.8 / 26.8 | 26.6 / 27.5 | 235 / 320 | 285 / 390 | 22.1 | 21.4 |
| **Median** | **25.0 / 26.6** | **26.6 / 28.1** | **235 / 375** | **280 / 435** | **21.4** | **20.1** |

Direct WebGPU reached submission sooner in every run. The GPU results changed order across runs. This measures the complete integration, including one small Luaua callback, address calculation, bridging, SDL and the browser. It cannot attribute the difference to an individual component or predict the cost of a full gameplay script.

- **CPU** — After 500 warmups, each of 101 paired samples averages 100 ticks. The first path alternates. The page validates 12 replay steps, an independent JS reference, rejection of a short output and the final bytes after 10,600 timed and warmup ticks.
- **Browser** — After 20 warmup pairs, each of 101 animation callbacks times both paths in alternating order. Elapsed time runs from tick through submission, including any SDL swapchain wait. This excludes presentation and is not an FPS measurement. Both paths run on the same page and can compete for resources.
- **GPU** — A separate 101-pair run uses render-pass timestamps and reads results after the loop. Browser timestamp quantization can produce equal start and end times, included as zeros. The page reports unavailable queries separately. Outside timing, the page checks WGSL readback of shared output, compares all mapped bytes and compares both nonblank canvas images pixel for pixel before and after rendering benchmarks.

Without a WebGPU adapter the page reports CPU results only. SDL may require more WebGPU features than the direct renderer. Initialization and validation failures appear on the page. The final `body[data-status]` is `pass`, `cpu-only` or `fail`.
