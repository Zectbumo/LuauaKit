# WAT Toolkit

The toolkit provides a reusable storage layout generator and a macro processor written in WAT. The generator emits WAT, JavaScript and WGSL from shared declarations. The processor expands WAT templates and maps generated lines to their sources.

- Keep the toolkit independent of its consumers. Storage policy, scheduling and game logic belong in examples.
- Keep `make`, `make check`, `make layouts`, `make macros` and `make reload` independent of the optional ECS example. Use the standalone record, sum and reload examples for toolkit checks and browser demos.
- Preserve module-owned memory for standalone modules. For hot reload, keep initialization explicit and reject implicit writes before attaching a candidate to host memory. Run `make check-reload` and the live JavaScript checks under `examples/reload/`.
- Build the optional ECS with `make ecs` and run its acceptance checks with `make check-ecs`. Keep all ECS-specific generation, validation and tests behind those targets.
- Use standard WAT, browser JavaScript modules, WGSL and portable make rules. Use 2-space code indentation and literal tabs in make recipes.
- The native build adapter in `host.c` handles output only. The generator owns the layout. WABT 1.0.41 is the baseline. Do not assume that the packaged interpreter supports WASI.
- Preserve the public Entity record layout and original test fixtures. Edit the source files that produce generated outputs.
- Test clean and incremental builds. When changing build dependencies, verify the default targets produce no ECS artifacts before checking the optional targets. Run live web checks in a secure browser context. Report CPU, browser and GPU outcomes separately, including any skipped or blocked checks.
- Keep changes within the toolkit. Use repository-relative paths in examples. Check staged files for credentials, personal details and machine-specific configuration before publishing.
