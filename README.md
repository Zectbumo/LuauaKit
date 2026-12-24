# WAT Toolkit

WAT Toolkit helps you write WebAssembly Text Format (WAT), share record layouts across languages and reload running modules. The WAT schema generator and Luaua macro processor run from the command line or a browser. Luaua projects can use packed record definitions as their source of truth.

- The [layout generator](examples/layouts/README.md) turns WebGPU storage declarations into WAT setters, JavaScript byte offsets, WGSL structs, [Luaua packed records](examples/layouts/README.md#luaua-packed-records) and reusable WAT stores.
- The [Luaua generator](examples/layouts/README.md#start-from-luaua) reads your `record.define` factories directly and emits standalone WAT setters, internal stores, JavaScript and WGSL.
- The [macro processor](examples/macros/README.md) expands parameterized templates, assigns local labels and traces generated lines to their source files and call sites.
- The [hot reload helper](examples/reload/README.md) checks a replacement's layout and ABI, then lets the host switch instances between calls while keeping the same linear memory. It uses standard JavaScript and WebAssembly APIs.

## Build and verify the toolkit

Use WABT 1.0.41 with its headers and static runtime, C and C++17 compilers, CMake 3.28 or later, make and standard shell utilities. On OpenBSD with the compiler set, install WABT and CMake with `doas pkg_add wabt cmake`.

The first native build downloads the [pinned Luaua source](cmake/Luaua.cmake) and verifies the archive. The macro processor and the record generator share its compiler and VM. Make builds the CLI at `build/watpp/luau` when needed. Set `CMAKE_BUILD_PARALLEL_LEVEL` to control parallelism. CMake caches dependencies under `build/watpp` and `build/watpp-web` across `make clean`.

```sh
make
make check
```

`make` builds both command-line tools, the original Entity layout, the multi-record sample, the macro sum and the hot reload demo. Use `make layouts`, `make macros` or `make reload` to build one sample and its prerequisites. Use `make luaua` to generate `examples/layouts/records.luau` from the sample schema.

Edit [entity.luau](entity.luau) to change the shared Entity record. Run `make from-luaua` to generate its standalone outputs and the [lights sample](examples/layouts/lights.luau). If you already have the packed-records CLI, `make from-luaua LUAUA=path/to/luau` skips the native tool build. Run `make check-luaua` to compare both generators byte for byte, including LF line endings and declaration order.

`make check` validates the Wasm modules, compares generated files with independent fixtures, runs the storage and macro examples with `wasm-interp` and checks diagnostics and source maps. It includes `make check-reload`, which uses WABT's `wast2json` and `spectest-interp` to run three instances on one memory. Browser checks run separately. Use `make clean` to remove make-generated files, including the optional ECS modules. The separate Emscripten build has its own build directory.

For a custom installation, put WABT’s binaries on `PATH`. To override the detected prefix, pass `WABT` to make, for example `make WABT="$WABT_PREFIX" check`. Use matching versions of the runtime, headers and `wasm2c`. The native adapters run on the development machine only. No WASI support is required.

## Try the tools

```sh
./emit js examples/layouts/records.schema
sh emit-luaua.sh stores entity.luau
./emit luaua examples/layouts/records.schema
./emit state examples/reload/state.schema
printf 'struct Light { id: u32, color: vec3f }\nstruct Pixel { id: i32, uv: vec2f }\n' | ./emit wgsl -
./watpp examples/macros/guards.watm examples/macros/sum.watm
./watpp -m examples/macros/guards.watm examples/macros/sum.watm
```

`./emit` accepts a schema file or `-` for stdin. Omit the input to generate the built-in Entity layout. `./watpp` takes source files in order and writes expanded WAT. Add `-m` to print the corresponding line map.

## Browser checks

After `make`, use a static server to serve the repository root in a secure browser context. To use either macro source explorer, activate Emscripten and run `make macros-web` as well. Keep the directory structure intact so the pages can load their JavaScript modules and Wasm files.

- [Record layouts](examples/layouts/index.html) previews your schema and downloads generated code. The sample checks compare all six outputs with the CLI, verify Wasm writes and padding, and read back eight records through WGSL.
- [Macro expansion](examples/macros/index.html) compares the expanded sum and its line map with the CLI. Select a line to see the source and each enclosing macro call.
- [Hot reload](examples/reload/index.html) runs a counter in host-owned memory. Switch between builds, try an incompatible layout or a broken binary, and check the first update after each switch. The page runs the JavaScript acceptance checks on a separate memory.
- [Entity layout regression](index.html) checks the original generated files, offsets, Wasm setters and WebGPU readback for two records.

## Optional ECS example

The [entity component system](examples/ecs/) uses the toolkit to move and pack 10,000 entities. Build and verify it separately from the repository root.

```sh
make ecs
make check-ecs
```

`make ecs` reflects [entity.luau](entity.luau) to generate `entity.js`, `entity.wgsl` and `examples/ecs/stores.wat`, then builds the simulation, its expanded WAT and its line map. The ECS build runs independently of the WAT schema generator. `make check-ecs` validates the modules, runs the acceptance scenario and compares the generated stores, kernel and map with fresh output.

After `make ecs`, open the [simulation](examples/ecs/index.html) for CPU benchmarks and WebGPU checks, or the [ECS source trace](examples/macros/index.html?ecs) to inspect the kernel expansion. The [memory map and host interface](examples/ecs/README.md#memory-and-ownership) describe the example's storage and calls.

The optional [Luaua and SDL3 benchmark](examples/ecs/shared/README.md) compares direct WebGPU and SDL_GPU with and without a Luaua callback. Both SDL paths pack directly into the mapped upload buffer. `make ecs` builds the shared WAT world and table packer. The [game logic comparison](examples/ecs/shared/LOGIC.md), [Luaua bytecode JIT](examples/ecs/shared/JIT.md) and [packed record benchmark](examples/ecs/shared/PACKED.md) use direct WebGPU throughout. The [native Luaua record benchmark](examples/ecs/shared/NATIVE.md) uses [Luaua feature/packed-records](https://github.com/Zectbumo/Luaua/tree/feature/packed-records) directly. All direct WebGPU logic modes share one Emscripten build. SDL has a separate build.

## Static hosting

Copy the files for the pages you want to serve into a fresh directory, preserving relative paths.

| Page | Files |
| --- | --- |
| Entity regression | `index.html`, `test.js`, `layout.wasm` and `entity.{wat,wasm,js,wgsl}` |
| Record layouts | `layout.wasm`, `layout.js` and `examples/layouts/{index.html,main.js,check.js,expected.js,records.schema,records.wat,records.wasm,records.js,records.wgsl,records.luau,records.stores,records.state}` |
| Macro explorer | `macro.wasm`, `macro-runtime.js`, `macro.js` and `examples/macros/{index.html,main.js,guards.watm,sum.watm,sum.expanded.wat,sum.map}` |
| Hot reload | `reload.js` and `examples/reload/{index.html,main.js,check.js,state.js,*.wasm}` |
| Optional ECS simulation | `entity.js`, `entity.wgsl`, `ecs-contract.js` and `examples/ecs/{index.html,main.js,check.js,bench.js,gpu.js,flow.wgsl,ecs.wasm}` |
| Optional ECS trace | Macro explorer assets plus `examples/ecs/{standalone.wat,stores.wat,world.wat,kernels.watm,workload.wat,ecs.expanded.wat,ecs.map}` |

## Where to edit

- [entity.luau](entity.luau) defines the 32-byte, 16-byte-aligned Entity. [layout.luau](layout.luau) reflects packed records. `expected.js` and `expected.wgsl` are independent fixtures.
- [layout.watm](layout.watm) contains the WAT schema generator. Make embeds the reflected Entity WGSL in `layout.wat` to preserve the default `./emit` and browser APIs.
- `macro.luau` handles tokenization, expansion, label allocation and source tracking. `watpp.cpp` embeds the script for native and browser builds. `assemble.sh` annotates WABT errors with source locations.
- `reload.js` compiles and checks each candidate. The host controls initialization, memory placement and when to switch. See [the integration guide](examples/reload/README.md#receive-rebuild-notifications).
- `cli.c` and `host.c` adapt the WAT layout generator for native use. `layout.js` and `macro.js` provide the browser APIs.
