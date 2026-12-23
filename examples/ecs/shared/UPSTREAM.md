# Local experiment with swapchain views and queue retirement

These notes and the two experimental patches are for local evaluation. SDL's [contributor instructions](https://github.com/libsdl-org/SDL/blob/main/AGENTS.md) ask contributors to avoid generative AI, and its [PR template](https://github.com/libsdl-org/SDL/blob/main/.github/PULL_REQUEST_TEMPLATE.md) requires author confirmation. The AI-generated patches and these notes are unsuitable for submission. See [the separate view-only measurements](VIEW_RESULTS.md) for results with stock fences.

On [SDL 5bd067c](https://github.com/libsdl-org/SDL/blob/5bd067cf1f16f27db721d142d2fbb6fbcde85c78/src/gpu/webgpu/SDL_gpu_webgpu.c), a single-threaded Emscripten application spent about 23 µs of host time per frame in swapchain acquisition. With the two changes below, the same workload spent about 13.5 µs. The texture view change is independently reviewable and has the clearest benefit.

## One view per acquired surface texture

[`0001-surface-view.patch`](0001-surface-view.patch) targets `WEBGPU_AcquireSwapchainTexture`. It currently builds a full view and a separate attachment view for layer 0, mip 0. Each call to the generic view helper also queries format, usage, mip count and layer count.

The acquired 2D surface texture has one layer and one mip. Create a default view once and use the address of the full-view pointer as the single attachment slot. The texture owns this view. Release it once and skip freeing the borrowed slot. Ordinary textures retain their existing view arrays. The slot must never be grown or reallocated. Return the width and height already read into the container header when callers ask for them.

Every successful acquisition still gets a fresh texture and view. No handle crosses a presentation or resize boundary for reuse. Surface reconfiguration, format selection and the maximum number of outstanding submissions remain in place.

## Retire completed submissions

[`0002-queue-retirement.patch`](0002-queue-retirement.patch) targets submission and resource retirement. The current acquisition path checks submitted command buffers and processes deferred destruction. It rebuilds temporary arrays and polls fences through `wgpuInstanceWaitAny` with a zero timeout.

- Compact both arrays in place, keeping capacity until device teardown. This retains memory at the high-water mark. Pending submissions are scanned in forward order.
- For single-threaded Emscripten only, allow the existing queue callback to set the signaled flag when completion is delivered. The callback touches only the flag. Resource destruction still happens in SDL. Unsignaled fences retain the existing query path. Native and pthread builds keep the original callback mode.
- Keep one queue completion registration per ordinary submission. SDL uses this signal to retire references and enforce the in-flight limit. The explicit `SubmitAndAcquireFence` path also creates a second public fence in this revision. The timed workload uses ordinary submits. Sharing those two fences would need independent ownership for the public handle and the internal retirement record.

## Reproduction and results

Follow the [paired build instructions](README.md#compare-stock-and-patched-sdl). Each animation frame runs direct WebGPU and both SDL builds in rotating order on separate devices. The workload packs 10,000 entities, uploads 320,000 bytes and draws six vertices per instance into a 1880 × 590 canvas. Each SDL build uses the same source revision, Release settings, Emscripten 6.0.12, Emdawnwebgpu and Asyncify.

Two sessions of headless Chrome 159 on Windows with hardware WebGPU (AMD RDNA-3) ran six loads each, alternating SDL device creation order. Within a load, discard 20 warmup rounds and keep the middle 81 of 101 matched rounds ranked by patched minus stock host rendering time. Exclude simulation time. The values below average those per-load means in µs for the scripted workload. Both patches were enabled together.

| Host interval | Stock | Patched |
| --- | ---: | ---: |
| Surface acquisition through return of texture and view | 15.59 | 8.81 |
| Polling completion fences during acquisition | 1.77 | 0.00 |
| Other pre-acquire work | 5.36 | 4.72 |
| **Total acquisition** | **22.72** | **13.53** |
| Completion registration after queue submit | 6.57 | 6.54 |

Acquisition improved by 7.0–12.2 µs across loads. The registration interval barely changed. Completion callbacks can now run outside the timed interval. These measurements cover time on the path to submission and exclude later event-loop work, GPU execution and presentation.

In a separate control with stage clocks disabled, median paired render savings including upload were 4.0 µs with scripting and 10.9 µs without. Upload variability dominated two loads. [Full results and limitations](README.md#combined-sdl-patch-measurements) include those loads and the direct renderer.

## Validation and review

The browser benchmark compared packed bytes, shader readback and nonblank pixels against direct WebGPU. It also issued three explicit fences before yielding, waited for any and all, queried and released them, waited for idle and rendered again. A follow-up run checked the acquisition dimensions at half size and compared pixels after restoration.

Open review questions include the borrowed view slot and callback lifetime, especially device loss and shutdown with outstanding work. Native WebGPU, pthreads, other browser engines, other adapters, HDR formats and device loss remain untested. The array compaction and view changes also affect native builds.
