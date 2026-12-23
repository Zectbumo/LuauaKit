# Typed record arrays for Luaua

**Recommendation — keep the experiment opt-in.** The memory saving over tables and classes is large. The evidence does **not** justify adding a permanent VM type to Luau yet. Explicit buffers use essentially the same memory, win the compiled tick at every scale tested and require no additional VM type tag. Records are attractive when code needs ordinary field access and a binary view of the same data.

The benchmark builds [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) at [281fa071](https://github.com/Zectbumo/Luaua/commit/281fa07148d96a8cccb441e034ad1b4d4f86c72f) directly. The control uses the branch’s [Luaua 0.751 main base](https://github.com/Zectbumo/Luaua/commit/8a22f03393b1d65f1b0653af0aa83973cb572e62). Both revisions and archive hashes are in [the shared dependency file](../../cmake/Luaua.cmake). This host needs no ECS, WAT, browser or GPU.

See the [record contract](https://github.com/Zectbumo/Luaua/blob/feature/packed-records/RECORDS.md), [design](DESIGN.md), [measurements](RESULTS.md), [issue draft](ISSUE.md) and [RFC draft](type-record-arrays.md).

## Historical measurements at 10,000 rows

The following results and original compatibility notes cover the earlier Luaua 0.745 experiment. The commands below run the published feature branch on 0.751.

Median µs per pass on one x64 machine. Tick operates on live objects and produces no binary output. Combined includes a complete export to separate storage.

| Representation | Live bytes | Interpreter tick | Native tick | Interpreter combined | Native combined |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tables | 1,920,048 | 235.95 | 108.50 | 1,169.55 | 533.65 |
| Classes | 1,200,160 | 278.45 | 309.00 | 1,229.60 | 946.80 |
| Buffer | 320,008 | 508.10 | 85.60 | 511.55 | 91.45 |
| Packed userdata | 680,160 | 367.60 | 322.55 | 373.40 | 327.05 |
| Records | 320,055 | 243.65 | 103.00 | 247.25 | 105.85 |
| Optimized C++ | 320,000 | — | 4.90 | — | 9.00 |

- Records saved **83.3%** of table storage and **73.3%** of class storage. An explicit buffer cost 47 fewer bytes. With the array live, the first full interpreter collection took 5.00 µs for records, 108.55 µs for tables and 142.55 µs for classes.
- Without export, interpreted records took 33.7% less time than packed userdata and 12.5% less than classes. Tables were competitive. Records took 3.3% longer than tables with overlapping tick quartiles, 20.7% longer on sequential scalar updates and 38.7% less time on random updates.
- Native records took 51.2% less tick time than the same code with record helpers only. This came with 24,616 versus 18,479 bytes of generated module code. Alternating field layouts defeated the cache and took 6.7% longer with the guards. The native tick still cost **20.3% more than buffers and 21.0× as much as C++**.
- Export changes the decision. The combined native pass took 80.2% less time than tables. The table path packs every field in script. An embedder with an optimized table packer would need its own comparison.
- At 1,000 and 100,000 rows, native record ticks took 10.24 and 1,018.75 µs, versus 8.67 and 871.40 µs for buffers. The gap persists outside the middle size. See [all workloads and quartiles](RESULTS.md).

**Repeatability matters.** A [second process](RESULTS.md#separate-validation-run) after the final optional-vector include fix was slower across all six approaches. At 10,000 rows it measured 177.65 µs for native records, 114.90 µs for buffers, 8.30 µs for C++ and 376.80 µs with record helpers. Interpreted records took 385.15 µs versus 314.00 µs for tables. Memory counts matched exactly. The main conclusions survived, but the size of the gap changed. The two runs are reported separately. No cause for the timing shift was established.

The [browser experiment](../../examples/ecs/shared/NATIVE.md) used different membership, eligibility, arithmetic, export and specialization rules. Its 11 µs result applied to a validated loop compiled as a unit. The native compiler here must support arbitrary functions, multiple layouts, interrupts and fallback. The two experiments do not estimate the same timing.

## Build and check

From the toolkit root, use a C++17 developer shell with CMake, Ninja and Python 3.10 or newer. On Windows use an x64 Visual Studio developer shell.

```sh
python experiments/records/run.py
```

CMake downloads both verified archives on the first build. The script builds the control in `build/main` and the feature in `build/records`. It exercises the branch’s RecordArrays case separately in interpreter and native modes, checks the flag-off environment, and runs the workload and analyzer checks. Set `CMAKE_BUILD_PARALLEL_LEVEL` to limit parallelism. Add `--no-build` to reuse these executables.

Use `python experiments/records/run.py --measure` to write four CSV files and `RESULTS.md` to the ignored `experiments/records/build/measurements/` directory. Each run replaces the previous local results. The historical 0.745 files beside this README stay intact. The compatibility comparison excludes the extra RecordArrays case so both binaries run the same suite. Inspect logs in `build/` for individual failures.

For local development, run the following from this directory, substituting a checkout of the feature branch. This separate build leaves the downloaded comparison and original measurements intact.

```sh
cmake -S . -B build/local -G Ninja -DCMAKE_BUILD_TYPE=Release -DLUAUA_SOURCE=path/to/Luaua
cmake --build build/local --target record-bench --parallel
build/local/record-bench > build/local/samples.csv
```

The [browser benchmark](../../examples/ecs/shared/NATIVE.md#build-and-run) can use the same checkout.

## Measurement method

The recorded run used Windows x64, Ryzen 9 7950X, MSVC 19.52.37029, CMake Release, default three-float vectors and Luaua optimization level 2. The C++ target uses precise floating point. No CPU affinity or clock locking was applied.

[The host](bench.cpp) creates a fresh VM for each path and round, uses the CLI default flags, enables experimental classes and records, sandboxes the environment and compiles [the same workload](workload.luau) with a constant representation selector. Native compilation includes cold functions and checks compilation status. Eleven functions compiled in each native module. Native execution can still call helpers or exit to the interpreter. The helper control suppresses only the new x64 lowering. C++ runs in the same executable. One full warmup round precedes 12 measured rounds at each size. The 12 paths rotate through all positions. Batches contain ten calls at 1,000 rows and one otherwise. Allocation runs once per sample.

- **Initialization** allocates dense storage and populates all fields. The schema, class definition, VM startup, bytecode, native compilation and destination buffer precede the timer. The userdata host allocates the same contiguous C++ array as the control and exposes tagged index views, direct getters and checked script writes.
- **Sequential and random** increment then decrement health. The cursor `k = (21*k+1) % n` visits each row once at these sizes. Timings include cursor arithmetic. Vector integration advances all positions by velocity times 1/8. A separate conditional pass increments health above three.
- **Mixed** reads health from alternating regular and alternate rows at one site. Records use a different ordinal and f64 for the alternate row. Other object paths use an alternate table. Buffers and C++ implement the equivalent selection explicitly. This phase includes selection and summation.
- **Tick** tests health, integrates active positions and subtracts 1/8 from active health. Half the rows qualify. Export writes all 32 bytes per row into a preallocated destination, using a copy for already packed storage. Combined performs both in succession. Every phase checks output bytes against the C++ state outside timing and mixed reads also check the sum. Precise binary fractions avoid confounding representation-dependent rounding.
- **Memory** measures the change in `lua_totalbytes` from immediately before initialization, plus external payload bytes for userdata. The host pauses automatic GC for initialization, measures before collection and after a full collection with the array live, then restarts GC. Release GC runs after dropping the array. These are whole-state collection costs. The pre-collection sample is a pressure proxy. It excludes non-VM process memory. C++ reports payload bytes and has no GC. JIT code bytes are separate. Allocator slack, process working set, schema setup and the common output are excluded.
- **Statistics** use medians and inclusive quartiles across rounds. The raw [samples](samples.csv), [summary](summary.csv) and [compatibility samples](compat.csv) preserve unfavorable results. Tiny copy and C++ times are sensitive to timer resolution. Checks between phases warm caches. One machine and synthetic workloads cannot establish general performance.

## Original 0.745 compatibility and validation

[The compatibility runner](compat.py) uses the fork's unmodified conformance suite and eight existing microbenchmarks from `bench/micro_tests`. Each mode rotates stock, patched flag off and patched flag on across three process launches per variant. The stock fork's benchmark support emits 23 sorted timings per case per launch with its half-open loops. The report pools 69 reported values per case. The performance comparison covers a subset of the fork’s suite. Unmodified upstream Luau was not benchmarked.

The largest enabled slowdown among those medians was 1.8% for native table search. Interpreter deltas ranged from −19.8% to +1.4%. Substantial shifts in both patched configurations may reflect code layout or process effects. These results do not prove negligible overhead. The flag disables library registration, analysis and inline generation. Compiled VM dispatch and per-state changes remain.

All six conformance configurations passed **94/101** cases with the same nine failing assertions in Tables, JitInliner, Coroutine, CoroutineHost, Debugger, IfLocal and JitInlinerLongJump. The comparison fails on changed results. Build-local logs retain details. The original fixtures remain intact.

[Runtime checks](check.luau) cover escaping rows, collection, equality, table keys, schema mutation attempts, bounds, invalid writes, numeric boundaries, vector lanes and polymorphism. They passed at O0, O2, native O2 and helper-only native O2. A Debug x64 native run and an interpreter build with four double-precision vector components also passed. [Strict analysis](typed.luau) passed and three invalid operations produced the expected diagnostics. The host verifies the C view and every exported row. Clean and incremental Release builds passed.

The separate toolkit reload check passed 12/12 WABT checks. Chrome 159 on a loopback secure context passed 12 updates across four instances and rejected seven invalid builds. This browser check covers the toolkit loader only. GPU and ARM64 execution were outside this native x64 run.
