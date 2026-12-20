# Reload WAT without resetting state

Keep one `WebAssembly.Memory` in the host. Each build imports it. The host calls the first build's initializer once, lets the old code run while a replacement compiles, then changes the function it calls between updates. The standalone [loader](../../reload.js) has no imports or build-time dependencies.

## Run the demo

Use the [toolkit prerequisites](../../README.md#build-and-verify-the-toolkit) and run these commands from the repository root.

```sh
make reload
make check-reload
```

Serve the repository root in a secure browser context, then open [Hot reload](index.html).

1. The host initializes the total to 100. Each v1 update adds 1.
2. Choose **Load v2**. The first update adds 5 to the running total. The history shows how many ticks survived and the total on both sides of the switch.
3. Choose **Try incompatible layout** to swap the two fields without changing the record size. **Try broken build** supplies a truncated binary. Both leave v2 running.
4. Choose **Load v1**. Each update adds 1 again.
5. With the page still open, change `DELTA` in [v2.watm](v2.watm), run `make reload` and choose **Load v2**. The button fetches fresh bytes even if v2 is already running. Restore the value to 5 and rebuild before running the sample's checks again.

The [demo host](main.js) uses a timer for updates and switches between calls. The two builds share [counter.watm](counter.watm) and [state.schema](state.schema). A host can use completely different WAT sources for successive builds.

## Declare the contract

Describe all persistent records together using the [layout schema](../layouts/README.md). Generate the macro constants and layout marker from that same declaration. For example, these commands build the first version from the repository root.

```sh
make emit watpp
d=examples/reload
./emit state "$d/state.schema" > "$d/state.watm"
./watpp "$d/state.watm" "$d/v1.watm" "$d/counter.watm" > counter.wat
wat2wasm --enable-annotations counter.wat -o counter.wasm
```

The inputs are WAT module fields. WABT accepts them without an outer `(module …)`. For a source with an explicit module, insert the generated fragment inside it. [build.sh](build.sh) also produces a line map and publishes the binary only after successful assembly.

- `./emit state` generates `%const` definitions such as `Counter_total` and `Counter_stride`. Use `@Counter_total` in WAT or pass it to a macro. Each field and stride uses one of [watpp's definition slots](../macros/README.md#limits).
- The same output embeds a `wattoolkit.layout` custom section. For this schema the payload is `Counter{ticks:u32@0,total:u32@4,}8/4`. It records declaration order, names, types, byte offsets, final stride and alignment. Whitespace and schema comments have no effect. The loader compares the whole description.
- Supply an application binary interface (ABI) identifier with `%string API "counter/1"` and `(@custom "wattoolkit.abi" @API)`. Change it when the meaning of an argument, base address convention, allocation scheme, units or other state rules change. Implementation details such as `DELTA` can change under the same ABI.
- Preserve both custom sections through any post-processing. Missing, empty, duplicated or invalid UTF-8 markers fail validation. The loader also compares the memory import names and limits, export names and kinds, and actual function parameter and result types. Reordering private functions is fine.

The host owns placement. Here `(import "env" "memory" (memory 1 1))` requests one fixed 64 KiB page. Bytes 0–7 hold the persistent counter. The word at byte 4096 is scratch for the last increment. Each call rewrites it before use. Reserve disjoint regions and keep any persistent allocator metadata in the layout. Generate host offsets with `./emit js` from the same schema.

For a standalone module, `./emit wat` still generates an exported, module-owned memory. Instantiate it normally. To supply your own memory alongside the generated setters, use `./emit stores` with a memory import and include the `state` fragment for reloading.

## Receive rebuild notifications

Keep the session, memory and update loop alive in the host. Here is a browser module at the repository root using the demo builds.

```js
import { attach } from './reload.js';

async function load(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('Build unavailable');
  return response.arrayBuffer();
}

const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
const session = await attach(await load('./examples/reload/v1.wasm'), memory);
session.current.exports.initialize(0); // Exactly once on this fresh allocation.
let step = session.current.exports.step;
setInterval(() => step(0, 4096), 200);

let request = 0;
export async function onBuilt(url) {
  const ticket = ++request;
  try {
    const bytes = await load(url);
    if (ticket !== request) return;
    const commit = await session.prepare(bytes);
    await new Promise(requestAnimationFrame);
    if (ticket === request) step = commit().exports.step;
  } catch (error) {
    if (ticket === request) console.warn('Keeping the current build', error);
  }
}
```

Have your file watcher run the build after source changes. On success, send the binary URL through your development server's existing event channel or call `onBuilt(url)` in its hot module replacement (HMR) callback. Exclude the Wasm update from full-page refreshes. If the host already has the bytes, pass an `ArrayBuffer` or view directly to `prepare`. The ticket above handles out-of-order network responses before they reach the loader.

- `attach(bytes, memory)` establishes the session's baseline and exposes `session.current`. Attachment never calls an export. Skip initialization when attaching to known compatible, populated memory. A new session cannot infer the format of existing bytes. Keep the original session for compatibility checks across rebuilds.
- `await session.prepare(bytes)` compiles, checks and instantiates a candidate. The previous instance stays current. Newer calls invalidate older pending commits, even if the newest build fails. Discarding a prepared commit leaves the session unchanged.
- `commit()` synchronously switches the instance once and returns it. Call it after the prior update returns, before the next one starts. The example uses the next animation frame between synchronous timer calls. A host with asynchronous work should wait for its own update or batch to finish. Rebind any cached exports together at that point. Normal updates call Wasm directly.

## Safety and limits

The loader snapshots the **module bytes** for compilation and inspection. It never copies, clears or reserves space in live memory. It uses the engine's validator and a small reader for signatures and instantiation effects that JavaScript module descriptors do not expose. It rejects start functions and active data segments before instantiation, even on first attachment. Passive data is allowed. Copy it explicitly during cold initialization if needed.

- The supported module imports exactly one unshared 32-bit memory and exports functions and optionally that memory. It accepts plain function types with scalar numbers, `v128`, `funcref` and `externref`. Shared memory, memory64, multiple memories, other imports, exported globals or tables, and GC types are outside this profile. Private tables and globals are local to each instance.
- Failed compilation, validation, linking or a stale commit leaves the current instance and its bytes intact. This guarantee ends when the host executes new code. Use trusted builds. A valid function can still trap or write an incorrect address after activation. The loader cannot prove the code obeys its declared layout, undo those writes or migrate incompatible data.
- Only memory bytes carry over automatically. Mutable globals, table entries, passive segment state, stacks and locals reset with each instance. JavaScript references to old exports still call the old code. Keep host resources in the host and refresh callbacks or handles as needed. Recreate typed views after memory growth. A page or host restart needs its own persistence mechanism.

## Automated checks

`make check-reload` validates the binaries and uses WABT to run v1 → v2 → v1 on one registered memory, with totals 101 → 106 → 107. It compares the test modules byte for byte with the demo builds. `make check` includes this test.

Opening the page runs [check.js](check.js) on a separate memory. It checks continuity during preparation, a reused input buffer, stale and repeated commits, recovery and warm attachment. It rejects a reordered layout, changed ABI marker, changed signature, start function, active data segment, private-table initialization trap and truncated binary. Only the tests snapshot memory to check every byte after each rejection. Automation can wait for `body[data-status="pass"]` or `body[data-status="fail"]`. A JavaScript host can also call `checkReload(load)` with a function returning a `Uint8Array` for each requested build name.

If you already use Node.js 24, you can run the same loader checks from the repository root after `make reload`. The build and browser demo use no Node.js tools or packages.

```sh
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { checkReload } from './examples/reload/check.js';
  const load = name => readFile('./examples/reload/' + name + '.wasm');
  console.log(await checkReload(load));
"
```
