# Swapchain view experiment with stock fences

These are local benchmark notes. [SDL's contribution guidance](https://github.com/libsdl-org/SDL/blob/main/AGENTS.md) asks contributors to avoid generative AI, and the [PR template](https://github.com/libsdl-org/SDL/blob/main/.github/PULL_REQUEST_TEMPLATE.md) requires personal authorship. This AI-assisted experiment, its code and its write-up are unsuitable for submission to SDL.

## Scope

The baseline was [SDL 5bd067c](https://github.com/libsdl-org/SDL/blob/5bd067cf1f16f27db721d142d2fbb6fbcde85c78/src/gpu/webgpu/SDL_gpu_webgpu.c). The stock backend matched that commit byte for byte. The view build matched a fresh copy with only [0001-surface-view.patch](0001-surface-view.patch) applied. Both use the original submission, fence, queue retirement and in-flight limit code.

The stock backend creates a full texture view and a separate attachment view of mip 0, layer 0. In this experiment a single default view serves both purposes for each newly acquired surface texture. The patch also avoids descriptor queries, the separate slot allocation and duplicate format and dimension lookups. The timed call passes null dimension outputs. The resize check exercises both dimension outputs outside the timers. The result measures this set of changes together.

The view slot borrows storage inside the texture. Its lifetime must follow that texture, it cannot grow, and the view must be released exactly once. Color attachments and multisample resolve targets index the attachment array. The workload exercises ordinary color attachment use. It does not cover multisample resolve, HDR formats, device loss, native WebGPU or other browser engines.

## Method

Follow the [view-only build instructions](README.md#swapchain-view-only). The test used Emscripten 6.0.12, Release builds, Asyncify, WABT 1.0.41, isolated headless Chrome 159.0.8154.113 on Windows and AMD RDNA-3 hardware WebGPU. Each of two browser sessions first loaded the standalone ECS example and then six comparisons. SDL device creation alternated between stock first and view first, with opposite starting orders across sessions. Each animation frame rotated the order of direct WebGPU and both SDL renderers. All paths used the same 10,000 entities, 320,000-byte upload and 1880 × 590 draw.

Each load discarded 20 warmups and recorded 101 matched rounds per simulation. Within each simulation, rank by the view build's rendering time minus stock, excluding the tick. Keep the middle 81 rounds for every stage. Controls have stage clocks disabled and use their own ranking. The profiler measures elapsed host time through submission. Presentation and later GPU completion fall outside that interval.

To repeat the aggregation, save each **Download CSV** under a distinct name and pass the files to [summarize_views.py](summarize_views.py). In the measurements archive the command is `python summarize_views.py "samples/*.csv"`. Savings are stock minus view. The browser's delta column has the opposite sign.

## Measurements

The table shows mean host times in µs across 12 loads. The acquisition subtotal includes the first three rows. Figures are rounded independently.

| Stage | Stock WAT | View WAT | Stock Luaua + WAT | View Luaua + WAT |
| --- | ---: | ---: | ---: | ---: |
| Surface texture and view | 15.06 | 8.57 | 15.84 | 9.26 |
| Poll completion fences | 1.54 | 1.73 | 1.83 | 1.56 |
| Other pre-acquire work | 5.70 | 5.08 | 5.50 | 5.19 |
| **Acquisition subtotal** | **22.30** | **15.38** | **23.16** | **16.01** |
| Register completion fence | 6.22 | 6.36 | 6.47 | 6.44 |
| Rendering excluding upload and simulation | 74.17 | 67.74 | 76.13 | 69.13 |

The surface interval starts immediately before `wgpuSurfaceGetCurrentTexture` and ends when SDL returns the acquired texture. It improved in all 12 loads per simulation. Mean savings were 6.49 µs for WAT (5.49–8.09 across loads) and 6.57 µs for Luaua + WAT (4.94–8.58). This is about 15% of the earlier 45 µs host rendering gap. The interval includes the surface call and SDL bookkeeping, so the data cannot assign the entire difference to the second view creation alone.

With stage probes off, the median paired reduction through submission including upload and excluding simulation was **7.38 µs for WAT** (12/12 faster) and **5.77 µs for Luaua + WAT** (9/12 faster). The full ranges were 1.23 to 91.42 µs and −12.16 to 96.30 µs. Load 11 had an unusually fast upload in the view build. Its profiled upload alone saved 71.48 and 77.65 µs respectively. All loads are included.

**CPU** — Median batched tick p50s for stock and view were 26.00 and 25.75 µs with WAT, 26.20 and 26.35 µs with Luaua.

**GPU** — Median render-pass means for stock and view were 20.10 and 21.75 µs with WAT, 21.10 and 19.15 µs with Luaua. The separate 101-draw timestamp runs show no consistent GPU speedup.

## Browser checks

All 12 loads passed byte comparisons, WGSL readback, pixel comparisons, explicit fence waits and resize checks. A separate untimed audit counted WebGPU calls on each SDL canvas. The counters associated each current texture with its canvas and each configured device with its queue. The audit included the full page lifecycle through the final checks and was excluded from the timing series.

| Browser call | Stock | View only |
| --- | ---: | ---: |
| Current texture acquired | 691 | 691 |
| Views created on these textures | 1,382 | 691 |
| Queue submissions | 694 | 694 |
| Completion registrations | 697 | 697 |

Every stock acquisition created two views, and every view-only acquisition created one. Three explicit-fence submissions account for the extra registrations. In `audit.json`, `canvas` denotes stock and `patchedCanvas` denotes view only. In `view-runs.csv`, each row records one load and simulation. CPU and GPU values use the browser table's displayed precision.
