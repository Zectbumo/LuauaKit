import { Entity } from '../../../entity.js';
import { samples } from '../bench.js';
import { check, checkReplay, compare, count, dt, populate, seed } from '../check.js';
import { renderer, verifyGPU } from '../gpu.js';

const el = id => document.getElementById(id);
const button = document.querySelector('button');
const stage = document.querySelector('section');
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const size = count * Entity.stride;
const batch = 5;
const warmup = 50;
const query = new URLSearchParams(location.search);
const reverse = query.has('reverse');
const native = query.has('native') || query.has('branch');
const packed = native || query.has('packed');
const jit = packed || query.has('jit');
if (jit) {
  document.body.classList.add('jit');
  document.title = el('title').textContent = 'Luaua bytecode to Wasm';
  el('mode').href = 'logic.html';
  el('mode').textContent = 'All seven paths ↗';
  el('csv').download = 'ecs-jit.csv';
  el('probe-title').textContent = 'What does compilation save?';
  el('probe-notes').textContent = 'Times in µs. Loop excludes field lookup. Savings compare each JIT with its interpreter in the same round. Setup runs once per world.';
  el('columns').replaceChildren(...['Luaua state', 'Loop', 'Lookup', 'WAT writes',
    'Update saved', 'Tick saved', 'Emit', 'Compile + link'].map(title => {
      const th = document.createElement('th');
      th.textContent = title;
      return th;
    }));
  el('notes').textContent = 'JIT Update includes fresh field lookup. The combined JIT tick shares that lookup with the packer. Interpreter paths resolve fields after updating. Standalone Pack always includes lookup for Luaua worlds.';
}
if (packed) {
  document.title = el('title').textContent = 'GPU-compatible packed records';
  el('packed').href = '?jit';
  el('packed').textContent = 'Bytecode JIT ↗';
  el('csv').download = 'ecs-packed.csv';
  el('notes').textContent = 'Packed rows are the upload buffer. They have no lookup or packing phase. The class JIT resolves fields once for the combined tick. Both paths include the live and mask checks.';
}
if (native) {
  document.title = el('title').textContent = 'Native Luaua records';
  el('native').href = '?packed';
  el('native').textContent = 'Packed userdata ↗';
  el('csv').download = 'ecs-native.csv';
  el('notes').textContent = 'The shader sees a 32-byte row. Live and mask occupy a separate two-byte row. Each JIT uses the loaded Luaua loop.';
}
button.onclick = () => location.reload();

function finish(status, message) {
  if (document.body.dataset.status === 'fail') return;
  document.body.dataset.status = status;
  el('status').textContent = message;
  button.disabled = false;
}

async function get(url) {
  const response = await fetch(url);
  check(response.ok, 'Unable to load ' + url);
  return response;
}

function percentile(xs, p = 0.5) {
  return xs.slice().sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
}

async function worlds() {
  const { default: createVM } = await import('./build/logic/logic.js').catch(error => {
    throw new Error('Build the logic target in build/logic first. See examples/ecs/shared/LOGIC.md.', { cause: error });
  });
  const standalone = await WebAssembly.compileStreaming(get('../ecs.wasm'));
  const shared = await WebAssembly.compileStreaming(get('world.wasm'));
  const packer = await WebAssembly.compileStreaming(get('table-pack.wasm'));
  const classCode = await (await get('entity.luaua')).text();
  // The embedded VM has no filesystem require. Evaluate the generated
  // module once per native world, before constructing its zero-based arrays.
  const recordCode = native
    ? 'local layouts = (function()\n' + await (await get('../../../entity.luau')).text() + 'end)()\n'
    : '';
  const fresh = () => new WebAssembly.Instance(standalone).exports;
  const reference = checkReplay(fresh);
  const wat = populate(fresh);
  const layout = Object.entries(Entity).map(([k, v]) => 'local ' + k + ' = ' + v);
  const source = layout.join('\n') + '\n' + await (await get('logic.luaua')).text();

  async function scripted(kind, label, compile = false) {
    const memory = new WebAssembly.Memory({ initial: 1024, maximum: 1024 });
    const vm = await createVM({ wasmMemory: memory });
    function fail() {
      throw new Error(label + ' · ' + vm.UTF8ToString(vm._logic_error()));
    }
    const denseWat = kind === 'recordsWat';
    const prelude = kind === 'classesWat' ? classCode + '\n' : kind === 'native' ? recordCode : '';
    if (!vm.ccall('start_logic', 'number', ['string', 'string', 'number', 'number'],
      [prelude + source, denseWat ? 'records' : kind, count, seed])) fail();
    const records = denseWat || kind === 'records' || kind === 'native';
    if (records) check(vm._record_data, 'Rebuild the logic target for packed records');
    const ptr = records ? vm._record_data(count, Entity.stride, Entity.align,
      Entity.position, Entity.health, Entity.velocity, Entity.id) : vm._logic_buffer(2, size);
    check(ptr > 0 && (!records || ptr % Entity.align === 0), label + ' output layout');
    if (kind === 'hybrid') {
      const base = vm._logic_buffer(1, 9 * 65536);
      check(base > 0, 'Hybrid world allocation');
      const w = populate(() => new WebAssembly.Instance(shared, { env: { memory, base } }).exports);
      // Only the hybrid VM receives a kernel binding. The Luaua function
      // chooses the phase and timestep and calls WAT once for the whole world.
      vm.runKernel = (phase, step) => {
        if (phase === 0) return w.step(ptr, size);
        if (phase === 1) {
          w.update(step);
          return 0;
        }
        return w.pack_into(ptr, size);
      };
    }
    const run = phase => {
      const n = vm._run_logic(phase);
      if (n < 0) fail();
      return n;
    };
    const update = () => run(1);
    // Keep the original hash loop in its own Wasm function. Select the
    // resolver once so each loop can be optimized independently.
    const resolve = { tablesWat: vm._table_fields, cachedWat: vm._cached_fields,
      classesWat: vm._class_fields }[kind];
    if (resolve || records) {
      const result = { kind, label, memory, output_ptr: () => ptr, update, records };
      if (records) {
        // Every row is already visible and occupies its final GPU slot.
        result.pack = () => count;
      } else {
        const writer = new WebAssembly.Instance(packer, { env: { memory } }).exports;
        result.lookup = () => {
          const fields = resolve();
          check(fields > 0, label + ' invalid entity or field type');
          return fields;
        };
        result.write = fields => writer.pack(fields, count, ptr, size);
        result.pack = () => result.write(result.lookup());
      }
      result.tick = () => {
        update();
        return result.pack();
      };
      if (denseWat) {
        const { update_records } = new WebAssembly.Instance(packer, { env: { memory } }).exports;
        const flags = vm._record_flags();
        check(update_records && flags > 0, 'Rebuild the packed WAT control with make ecs');
        result.update = () => update_records(ptr, flags, count, dt);
        result.tick = () => {
          result.update();
          return count;
        };
      }
      if (!compile) return result;
      result.kind += 'Jit';
      result.baseline = kind;
      result.compile = async () => {
        check(result.tick() === count, 'Interpreter warmup');
        const { lowerUpdate } = await import('./update-jit.js');
        const start = performance.now();
        check(vm._describe_update, 'Rebuild the logic target with JIT support');
        check(vm._describe_update(), label + ' needs plain writable rows and a fixed update closure');
        const bytes = lowerUpdate(vm.updateProto, count, records ? Entity : null);
        const middle = performance.now();
        const module = await WebAssembly.compile(bytes);
        const { update: advance } = new WebAssembly.Instance(module, { env: { memory } }).exports;
        const end = performance.now();
        result.setup = { emit: (middle - start) * 1000, compile: (end - middle) * 1000,
          words: vm.updateProto.words, bytes: bytes.length };
        if (records) {
          const flags = vm._record_flags();
          check(flags > 0, 'Record metadata');
          result.update = () => advance(ptr, flags);
          result.tick = () => {
            advance(ptr, flags);
            return count;
          };
        } else {
          // No VM re-entry while the loop and packer borrow these addresses.
          const { lookup, write } = result;
          result.update = () => advance(lookup());
          result.tick = () => {
            const fields = lookup();
            advance(fields);
            return write(fields);
          };
          result.bindLoop = () => {
            const fields = lookup();
            return () => advance(fields);
          };
        }
      };
      return result;
    }
    return { kind, label, memory, output_ptr: () => ptr,
      tick: () => run(0), update, pack: () => run(2) };
  }

  const baseline = { kind: 'wat', label: 'WAT', memory: wat.memory, output_ptr: wat.output_ptr,
    tick: () => wat.tick(dt), update: () => wat.update(dt), pack: wat.pack };
  const paths = packed ? [
    baseline,
    await scripted('classesWat', 'Classes · VM'),
    await scripted('classesWat', 'Classes · JIT', true),
    await scripted('records', 'Userdata · VM'),
    await scripted('records', 'Userdata · JIT', true),
    ...(native ? [
      await scripted('native', 'Native · VM'),
      await scripted('native', 'Native · JIT', true)
    ] : []),
    await scripted('recordsWat', 'Records · WAT')
  ] : jit ? [
    baseline,
    await scripted('cachedWat', 'Tables · VM'),
    await scripted('cachedWat', 'Tables · JIT', true),
    await scripted('classesWat', 'Classes · VM'),
    await scripted('classesWat', 'Classes · JIT', true)
  ] : [
    baseline,
    await scripted('hybrid', 'Luaua → WAT'),
    await scripted('buffer', 'Luaua · buffer'),
    await scripted('tables', 'Luaua · tables'),
    await scripted('tablesWat', 'Tables · hash → WAT'),
    await scripted('cachedWat', 'Tables · cached → WAT'),
    await scripted('classesWat', 'Classes → WAT')
  ];
  // Alternate which closure pays the first compilation cost.
  for (const path of reverse ? paths.slice().reverse() : paths) {
    if (path.compile) await path.compile();
  }
  for (const path of paths) {
    path.bytes = new Uint8Array(path.memory.buffer, path.output_ptr(), size);
    path.row = el('rows').insertRow();
    if (path.compile) path.row.classList.add('compiled');
    const th = document.createElement('th');
    th.textContent = path.label;
    path.row.append(th);
    for (let i = 0; i < 9; i++) path.row.insertCell().textContent = '—';
    path.data = { update: [], pack: [], combined: [], tick: [], submit: [], rest: [], gpu: [] };
    for (let i = path.compile ? 1 : 0; i < 12; ++i) check(path.tick() === count, path.label + ' replay count');
    compare(path.bytes, reference, path.label + ' vs. reference');
    path.update();
    check(path.pack() === count, path.label + ' split count');
  }
  verify(paths, 'split vs. WAT');
  return paths;
}

function verify(paths, label) {
  for (const path of paths.slice(1)) compare(path.bytes, paths[0].bytes, path.label + ' ' + label);
}

// Rotate the starting path and direction once per pair of rounds.
function order(paths, i) {
  const start = Math.floor(i / 2);
  return paths.map((_, j) => {
    const k = (start + (i % 2 ? -j : j) + paths.length) % paths.length;
    return paths[reverse ? paths.length - 1 - k : k];
  });
}

// Independent probes on an unchanged world. The uninstrumented pack and
// combined columns always include lookup, even for the WAT packer.
function profileTablePack(paths) {
  for (const { data } of paths) {
    data.lookup = [];
    data.write = [];
  }
  for (let i = 0; i < samples; ++i) {
    for (const { lookup, write, data } of order(paths, i)) {
      let fields, n;
      const start = performance.now();
      for (let j = 0; j < batch; ++j) fields = lookup();
      const middle = performance.now();
      for (let j = 0; j < batch; ++j) n = write(fields);
      const end = performance.now();
      check(n === count, 'WAT pack count');
      data.lookup.push((middle - start) * 1000 / batch);
      data.write.push((end - middle) * 1000 / batch);
    }
  }
  if (jit) return;
  const hash = paths.find(path => path.kind === 'tablesWat').data;
  for (const { label, data } of paths) {
    const row = el('bridge').insertRow();
    const title = document.createElement('th');
    title.textContent = label;
    row.append(title);
    const saved = key => percentile(hash[key].map((v, i) => v - data[key][i]));
    for (const value of [percentile(data.lookup), percentile(data.write),
      saved('lookup'), saved('pack'), saved('combined')]) {
      row.insertCell().textContent = value.toFixed(1);
    }
  }
}

function profileJit(paths) {
  // The raw loop diagnostic amortizes one lookup over a batch and excludes
  // it from the timer. Every world advances the same number of steps.
  for (const path of paths) path.data.loop = [];
  for (let i = 0; i < samples; ++i) {
    for (const path of order(paths, i)) {
      const run = path.bindLoop ? path.bindLoop() : path.update;
      const start = performance.now();
      for (let j = 0; j < batch; ++j) run();
      path.data.loop.push((performance.now() - start) * 1000 / batch);
    }
  }
  for (const path of paths) check(path.pack() === count, 'Loop probe count');
  const worlds = paths.filter(path => path.lookup || (path.records && path.kind !== 'recordsWat'));
  profileTablePack(worlds.filter(path => path.lookup));
  for (const { label, data, baseline, setup } of worlds) {
    const row = el('bridge').insertRow();
    const title = document.createElement('th');
    title.textContent = label;
    row.append(title);
    const vm = worlds.find(p => p.kind === baseline);
    const saved = key => vm && percentile(vm.data[key].map((v, i) => v - data[key][i]));
    for (const value of [percentile(data.loop), data.lookup && percentile(data.lookup),
      data.write && percentile(data.write),
      saved('update'), saved('combined'), setup?.emit, setup?.compile]) {
      row.insertCell().textContent = value?.toFixed(1) ?? '—';
    }
  }
  if (native) {
    const times = kind => worlds.find(path => path.kind === kind).data.combined;
    const saved = (base, variant) => {
      const delta = percentile(times(base).map((v, i) => v - times(variant)[i]));
      return Math.abs(delta) < 0.05 ? 0 : delta;
    };
    el('effects').textContent = 'Median paired CPU savings vs. packed userdata · '
      + saved('records', 'native').toFixed(1) + ' µs interpreted · '
      + saved('recordsJit', 'nativeJit').toFixed(1) + ' µs compiled. '
      + 'The two-array update emits a '
      + worlds.find(p => p.kind === 'nativeJit').setup.bytes + '-byte Wasm module.';
  } else {
    el('effects').textContent = worlds.filter(p => p.setup).map(p =>
      p.label + ' · ' + p.setup.words + ' bytecode words → ' + p.setup.bytes + ' Wasm bytes').join(' / ');
  }
}

async function cpu(paths) {
  const phases = ['update', 'pack', 'combined'];
  for (let i = 0; i < warmup; ++i) {
    for (const path of paths) {
      path.update();
      path.pack();
      path.tick();
    }
  }
  verify(paths, 'warmup');
  for (let i = 0; i < samples; ++i) {
    if (i % 8 === 0) {
      el('status').textContent = 'Timing CPU batches · ' + i + ' / ' + samples;
      await frame();
    }
    for (const path of order(paths, i)) {
      for (let j = 0; j < phases.length; ++j) {
        // Finish the final round with current output on every path. Packed
        // worlds change the output even when timing the update alone.
        const key = phases[((packed ? samples - 1 - i : i) + j) % phases.length];
        if (path.records && key === 'pack') continue;
        const run = key === 'combined' ? path.tick : path[key];
        const start = performance.now();
        let n;
        for (let k = 0; k < batch; ++k) n = run();
        path.data[key].push((performance.now() - start) * 1000 / batch);
        if (key !== 'update') check(n === count, path.label + ' ' + key + ' count');
      }
    }
  }
  verify(paths, 'timed output');
  for (const path of paths) {
    const { update, pack, combined } = path.data;
    const stats = [percentile(update), path.records ? null : percentile(pack), percentile(combined), percentile(combined, .95)];
    stats.forEach((v, i) => path.row.cells[i + 1].textContent = v?.toFixed(1) ?? '—');
    check(path.pack() === count, 'Repack count');
  }
  if (jit) {
    profileJit(paths);
    verify(paths, 'after loop probes');
    return;
  }
  const hashPath = paths.find(path => path.kind === 'tablesWat');
  const tables = paths.find(path => path.kind === 'tables');
  profileTablePack(paths.filter(path => path.lookup));
  verify(paths, 'repacked state');
  const saved = key => percentile(tables.data[key].map((v, i) => v - hashPath.data[key][i]));
  el('effects').textContent = 'Hash + WAT vs. Luaua packing · Median paired CPU savings · '
    + saved('pack').toFixed(1) + ' µs packing · '
    + saved('combined').toFixed(1) + ' µs updating and packing';
}

async function verifyPixels(paths) {
  const copy = document.createElement('canvas');
  copy.width = 1880;
  copy.height = 590;
  const ctx = copy.getContext('2d', { willReadFrequently: true });
  await frame();
  let first;
  for (const path of paths) {
    path.draw();
    ctx.drawImage(path.canvas, 0, 0);
    const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
    if (first) compare(pixels, first, path.label + ' pixels');
    else {
      check(pixels.some((v, i) => i % 4 === 0 && v > 100), 'Blank image');
      first = pixels;
    }
  }
  verify(paths, 'render data');
}

async function timePasses(device, paths) {
  if (!device.features.has('timestamp-query')) return 'GPU timestamps unavailable';
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const writes = { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
  const U = GPUBufferUsage;
  const pair = device.createBuffer({ size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC });
  const results = device.createBuffer({
    size: paths.length * samples * 16, usage: U.MAP_READ | U.COPY_DST
  });
  for (let i = 0; i < samples; ++i) {
    await frame();
    for (const path of order(paths, i)) {
      const slot = paths.indexOf(path) * samples + i;
      path.draw({ writes, resolve(encoder) {
        encoder.resolveQuerySet(querySet, 0, 2, pair, 0);
        encoder.copyBufferToBuffer(pair, 0, results, slot * 16, 16);
      } });
    }
  }
  await results.mapAsync(GPUMapMode.READ);
  const times = new BigUint64Array(results.getMappedRange());
  for (const [j, path] of paths.entries()) {
    for (let i = 0; i < samples; ++i) {
      const k = (j * samples + i) * 2;
      check(times[k + 1] >= times[k], 'Reversed GPU timestamps');
      path.data.gpu.push(Number(times[k + 1] - times[k]) / 1000);
    }
    const mean = path.data.gpu.reduce((a, b) => a + b) / samples;
    path.row.cells[9].textContent = mean ? mean.toFixed(1) : '< resolution';
  }
  results.unmap();
  results.destroy();
  pair.destroy();
  querySet.destroy();
  return samples + ' GPU passes per path';
}

async function render(paths, adapter) {
  const requiredFeatures = adapter.features.has('timestamp-query') ? ['timestamp-query'] : [];
  const device = await adapter.requestDevice({ requiredFeatures });
  device.addEventListener('uncapturederror', e => finish('fail', e.error.message));
  device.lost.then(info => finish('fail', 'Device lost ' + info.message));
  const struct = await (await get('../../../entity.wgsl')).text();
  const code = struct + await (await get('../flow.wgsl')).text();
  await verifyGPU(device, struct, paths.map(path => path.bytes));
  for (const path of paths) {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    caption.textContent = path.label;
    path.canvas = document.createElement('canvas');
    path.canvas.width = 1880;
    path.canvas.height = 590;
    figure.append(path.canvas, caption);
    stage.append(figure);
    path.draw = await renderer(device, path.canvas, code, {
      memory: path.memory, output_ptr: path.output_ptr,
      tick() {
        const start = performance.now();
        const n = path.tick();
        path.last = (performance.now() - start) * 1000;
        return n;
      }
    });
  }
  stage.hidden = false;
  await verifyPixels(paths);
  el('status').textContent = 'Timing direct WebGPU submissions…';
  for (let i = 0; i < samples + 20; ++i) {
    await frame();
    for (const path of order(paths, i)) {
      const start = performance.now();
      path.draw();
      const us = (performance.now() - start) * 1000;
      if (i < 20) continue;
      path.data.tick.push(path.last);
      path.data.submit.push(us);
      path.data.rest.push(us - path.last);
    }
  }
  verify(paths, 'after submissions');
  for (const path of paths) {
    const { tick, submit, rest } = path.data;
    const stats = [percentile(tick), percentile(submit), percentile(submit, .95), percentile(rest)];
    stats.forEach((v, i) => path.row.cells[i + 5].textContent = v.toFixed(1));
  }
  el('status').textContent = 'Measuring GPU passes…';
  const { vendor, architecture } = adapter.info;
  el('gpu').textContent = [vendor, architecture, adapter.info.isFallbackAdapter ? 'fallback' : 'hardware',
    crossOriginIsolated ? 'isolated' : 'standard clock', await timePasses(device, paths)].join(' · ');
  await verifyPixels(paths);
  await device.queue.onSubmittedWorkDone();
  await frame();
}

function exportCSV(paths) {
  const keys = [...Object.keys(paths[0].data), 'lookup', 'write'];
  const extra = jit ? ['emit_us', 'compile_us', 'words', 'bytes'] : [];
  const rows = [['path', 'round', 'reverse', ...keys.map(k => k + '_us'), ...extra]];
  for (const { kind, data, setup } of paths) {
    for (let i = 0; i < samples; ++i) {
      const once = i === 0 && setup ? [setup.emit, setup.compile, setup.words, setup.bytes] : extra.map(() => '');
      rows.push([kind, i, Number(reverse), ...keys.map(k => data[k]?.[i]?.toFixed(3) ?? ''), ...once]);
    }
  }
  const link = el('csv');
  link.href = URL.createObjectURL(new Blob([rows.map(r => r.join(',')).join('\n') + '\n'],
    { type: 'text/csv' }));
  link.hidden = false;
}

async function main() {
  check(isSecureContext, 'Use a secure browser context');
  const paths = await worlds();
  await cpu(paths);
  el('status').textContent = 'Checking WebGPU outputs…';
  const adapter = await navigator.gpu?.requestAdapter();
  if (adapter) await render(paths, adapter);
  exportCSV(paths);
  if (adapter) finish('pass', 'Passed · All ' + (native ? 'eight' : packed ? 'six' : jit ? 'five' : 'seven') + ' paths matched on bytes, WGSL readback and rendered pixels.');
  else finish('cpu-only', 'CPU passed · No WebGPU adapter available.');
}

main().catch(error => {
  console.error(error);
  finish('fail', String(error));
});
