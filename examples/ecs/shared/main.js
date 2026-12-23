import { Entity } from '../../../entity.js';
import { check, checkReplay, compare, count, dt, populate } from '../check.js';
import { batch, samples } from '../bench.js';
import { renderer, verifyGPU } from '../gpu.js';
import { recordProfile, showProfiles } from './profile.js';

const el = id => document.getElementById(id);
const size = count * Entity.stride;
const button = document.querySelector('button');
const stage = document.querySelector('section');
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
button.onclick = () => location.reload();

function finish(status, message) {
  if (document.body.dataset.status === 'fail') return;
  document.body.dataset.status = status;
  el('status').textContent = message;
  button.disabled = false;
}

function fail(error) {
  console.error(error);
  finish('fail', String(error));
}

async function get(path) {
  const response = await fetch(path);
  check(response.ok, 'Could not load ' + path);
  return response;
}

function percentile(times, p = 0.5) {
  const sorted = times.slice().sort((a, b) => a - b);
  return sorted[Math.ceil(p * times.length) - 1];
}

function report(row, column, times) {
  el(row).cells[column].textContent = percentile(times).toFixed(1);
  el(row).cells[column + 1].textContent = percentile(times, 0.95).toFixed(1);
}

function cpu(paths) {
  for (let i = 0; i < 500; ++i) {
    for (const path of paths) path.tick();
  }
  for (let i = 0; i < samples; ++i) {
    for (let j = 0; j < paths.length; ++j) {
      const path = paths[(i + j) % paths.length];
      const start = performance.now();
      for (let k = 0; k < batch; ++k) path.tick();
      path.ticks.push((performance.now() - start) * 1000 / batch);
    }
  }
  for (const path of paths) report(path.id, 1, path.ticks);
}

// Batch the same binding and script, with no simulation or drawing between
// calls. This only updates the clock and previous-position scratch words.
function callbackCost(callback) {
  const times = [];
  const calls = 1000;
  for (let i = 0; i < samples; ++i) {
    const start = performance.now();
    for (let j = 0; j < calls; ++j) callback();
    times.push((performance.now() - start) * 1000 / calls);
  }
  return percentile(times);
}

// Each round uses two animation frames. Reverse the script order and the
// renderer order independently, keeping both worlds in each pair in sync.
async function rounds(pairs, warmup, run, profile = false) {
  for (let i = -warmup; i < samples; ++i) {
    // Keep the same submission order for both halves of a matched round.
    // Reverse the probe/control order independently of mode and renderer.
    for (let k = 0; k < (profile ? 2 : 1); ++k) {
      const trace = profile && Boolean(k ^ ((i >> 2) & 1));
      for (let j = 0; j < 2; ++j) {
        await nextFrame();
        const mode = (i & 1) ^ j;
        const group = pairs[mode];
        // Rotate the first renderer and reverse direction so each of the
        // six orders occurs equally often in complete comparison cycles.
        const start = Math.floor(i / 2) + mode;
        const stride = (i & 1) ? 1 : -1;
        for (let pos = 0; pos < group.length; pos++) {
          const slot = ((start + pos * stride) % group.length + group.length) % group.length;
          await run(group[slot], i, mode, trace, pos === 0);
        }
      }
    }
  }
}

function difference(a, b, phase = 'frames') {
  const median = percentile(a[phase].map((v, i) => v - b[phase][i]));
  return (median > 0 ? '+' : '') + median.toFixed(1) + ' µs';
}

// Check both presented images in the same task before the browser recycles them.
function pixels(canvas) {
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  return ctx.getImageData(0, 0, copy.width, copy.height).data;
}

// WebGPU returns nanoseconds on both paths. Include equal timestamps in
// the mean because browsers may round a short render pass down to zero.
function meanPass(words) {
  let total = 0n;
  for (let i = 0; i < words.length; i += 2) {
    check(words[i + 1] >= words[i], 'Reversed GPU timestamp');
    total += words[i + 1] - words[i];
  }
  return total ? (Number(total) / samples / 1000).toFixed(1) : '< resolution';
}

async function timeGPU(device, pairs, hosts) {
  if (!device.features.has('timestamp-query')) return 'GPU timestamps unavailable.';
  const slots = samples * pairs.length;
  for (const { rt, requireOK } of hosts) {
    const supported = rt._start_timer(slots);
    if (!supported) return 'SDL GPU timestamps unavailable.';
    requireOK(supported > 0);
  }
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const U = GPUBufferUsage;
  const pair = device.createBuffer({ size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC });
  const results = device.createBuffer({ size: 16 * slots, usage: U.MAP_READ | U.COPY_DST });
  const writes = { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 };
  await rounds(pairs, 0, (path, i, mode) => {
    const slot = mode * samples + i;
    return path.draw({ slot, writes, resolve(encoder) {
      encoder.resolveQuerySet(querySet, 0, 2, pair, 0);
      encoder.copyBufferToBuffer(pair, 0, results, 16 * slot, 16);
    } });
  });
  function reportPass(buffer, offset, rendererIndex) {
    pairs.forEach((paths, mode) => {
      const words = new BigUint64Array(buffer, offset + mode * samples * 16, samples * 2);
      el(paths[rendererIndex].id).cells[5].textContent = meanPass(words);
    });
  }
  await results.mapAsync(GPUMapMode.READ);
  reportPass(results.getMappedRange(), 0, 0);
  results.unmap();
  results.destroy();
  pair.destroy();
  querySet.destroy();
  for (const [i, { rt, memory, requireOK }] of hosts.entries()) {
    const ptr = requireOK(await rt.ccall('map_times', 'number', [], [], { async: true }));
    try {
      reportPass(memory.buffer, ptr, i + 1);
    } finally {
      rt._unmap_times();
    }
  }
  return samples + ' timestamped draws per path';
}

async function main() {
  check(isSecureContext, 'Serve the repository in a secure context');
  el('clock').textContent = crossOriginIsolated ? 'Isolated browser context' : 'Standard browser clock · short samples may be rounded';
  const params = new URLSearchParams(location.search);
  const comparing = params.has('compare');
  const variant = params.get('compare') || 'patched';
  const labels = { local: 'Local', view: 'View only', patched: 'Patched' };
  check(Object.hasOwn(labels, variant), 'Use ?compare=local, ?compare=view or ?compare');
  const label = labels[variant];
  let gpuError;
  async function host(folder, canvas) {
    const { default: createRuntime } = await import('./build/' + folder + '/runtime.js').catch(error => {
      throw new Error('Could not load build/' + folder + '/runtime.js. See the build steps in examples/ecs/shared/README.md.', { cause: error });
    });
    const memory = new WebAssembly.Memory({ initial: 1024, maximum: 1024 });
    const rt = await createRuntime({
      wasmMemory: memory, canvas: el(canvas),
      printErr(message) {
        console.warn(message);
        if (/error|lost/i.test(message)) gpuError = new Error(message);
      }
    });
    function requireOK(value) {
      if (!value) throw new Error(rt.UTF8ToString(rt._last_error()) || 'Runtime call failed');
      return value;
    }
    const [built, backend] = rt._sdl_build ? rt.UTF8ToString(rt._sdl_build()).split(':') : [];
    check(built === folder, 'Wrong or outdated SDL build. Rebuild build/' + folder + ' and reload.');
    return { rt, memory, requireOK, canvas, backend };
  }
  const stock = await host('web', 'canvas');
  const hosts = [stock];
  if (comparing) {
    el('variant').hidden = false;
    const candidate = await host(variant, 'patchedCanvas');
    hosts.push(candidate);
    const descriptions = {
      local: 'Local checkout · WebGPU source hashes ' + stock.backend + ' (stock) and '
        + candidate.backend + ' (local).' + (stock.backend === candidate.backend ? ' Source files match.' : ''),
      view: 'Stock vs. swapchain view only · Both builds use stock fence handling.',
      patched: 'Stock vs. both patches · Swapchain view and queue retirement.'
    };
    el('variant').textContent = descriptions[variant];
    for (const element of document.querySelectorAll('[data-label]')) element.textContent = label;
    for (const element of document.querySelectorAll('[data-comparison]')) element.hidden = false;
    for (const mode of ['Wat', 'Script']) el('patched' + mode).id = variant + mode;
    const suffix = variant === 'local' ? '-' + candidate.backend : '';
    el('csv').download = 'ecs-stages-' + variant + suffix + '.csv';
  }
  const script = await (await get('world.luaua')).text();
  const standalone = await WebAssembly.compileStreaming(get('../ecs.wasm'));
  const fresh = () => new WebAssembly.Instance(standalone).exports;
  const reference = checkReplay(fresh);
  const original = populate(fresh);
  const module = await WebAssembly.compileStreaming(get('world.wasm'));
  const directWat = {
    id: 'directWat', memory: original.memory, output_ptr: original.output_ptr,
    tick: () => original.tick(dt),
    bytes: new Uint8Array(original.memory.buffer, original.output_ptr(), size)
  };

  function imported(id, index, runtime = stock) {
    const { rt, memory, requireOK } = runtime;
    const scripted = index !== undefined;
    const base = requireOK(scripted
      ? rt.ccall('start_world', 'number', ['number', 'string'], [index, script])
      : rt._plain_world());
    const dst = requireOK(rt._cpu_output(size));
    check(base + 9 * 65536 <= memory.buffer.byteLength, 'World extent');
    const world = populate(() => new WebAssembly.Instance(module, { env: { memory, base } }).exports);
    check(world.memory === memory, 'Shared memory identity');
    check(dst % Entity.align === 0, 'CPU output alignment');
    try {
      world.step(dst, size - 1);
      throw new Error('Short destination accepted');
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    }
    const scratch = new DataView(memory.buffer, base + 0x88000, 8);
    // WAT-only SDL reads the same f32 from the same offset without VM calls.
    if (!scripted) scratch.setFloat32(0, dt, true);
    const callback = scripted ? () => requireOK(rt._script_step(index)) : null;
    function step(ptr) {
      if (callback) callback();
      return world.step(ptr, size);
    }
    return { id, memory, output_ptr: () => dst, bytes: new Uint8Array(memory.buffer, dst, size), scratch,
      callback, step, tick: () => step(dst) };
  }

  const sdlWat = imported('sdlWat');
  const directScript = imported('directScript', 0);
  const sdlScript = imported('sdlScript', 1);
  const pairs = [[directWat, sdlWat], [directScript, sdlScript]];
  if (comparing) {
    pairs[0].push(imported(variant + 'Wat', undefined, hosts[1]));
    pairs[1].push(imported(variant + 'Script', 1, hosts[1]));
  }
  const paths = pairs.flat();
  for (const path of paths) {
    path.ticks = [];
    path.frames = [];
    path.inFrame = [];
    path.render = [];
    path.profiles = [];
  }
  const expected = directWat.bytes;
  const positions = new DataView(original.memory.buffer);
  for (let i = 0; i < 12; ++i) {
    const previous = positions.getUint32(0, true);
    for (const path of paths) {
      if (path.callback) path.scratch.setFloat32(0, NaN, true);
      check(path.tick() === count, path.id + ' record count');
      if (path.callback) {
        check(path.scratch.getUint32(4, true) === previous, path.id + ' position');
      }
      if (path !== directWat) compare(path.bytes, expected, path.id + ' replay ' + i);
    }
  }
  compare(expected, reference, 'Replay vs. reference');
  el('status').textContent = 'Timing CPU paths…';
  await nextFrame();
  cpu(paths);
  for (const path of paths.slice(1)) compare(path.bytes, expected, path.id + ' after CPU timing');
  const cost = callbackCost(sdlScript.callback);
  el('cpu').textContent = 'All worlds matched after 10,600 CPU ticks. The isolated Luaua callback took '
    + cost.toFixed(3) + ' µs per call (median of 1,000-call batches).';
  el('status').textContent = 'Preparing WebGPU renderers…';
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return finish('cpu-only', 'CPU passed. No WebGPU adapter available.');
  const info = adapter.info;
  el('gpu').textContent = [info?.vendor, info?.architecture, info?.isFallbackAdapter ? 'fallback' : ''].filter(Boolean).join(' ');
  const requiredFeatures = adapter.features.has('timestamp-query') ? ['timestamp-query'] : [];
  const device = await adapter.requestDevice({ requiredFeatures });
  device.addEventListener('uncapturederror', event => fail(event.error));
  device.lost.then(info => fail('Device lost. ' + info.message));
  const struct = await (await get('../../../entity.wgsl')).text();
  const code = struct + await (await get('../flow.wgsl')).text();
  await verifyGPU(device, struct, paths.map(path => path.bytes));
  // Time the real simulation inside the draw as well as in hot CPU batches.
  // Mapping, unmapping and the Asyncify bridge stay in the renderer interval.
  function timedTick(path, run, arg) {
    const start = performance.now();
    const n = run(arg);
    path.lastTick = (performance.now() - start) * 1000;
    return n;
  }
  for (const [direct] of pairs) {
    direct.draw = await renderer(device, el('direct'), code, {
      memory: direct.memory,
      output_ptr: direct.output_ptr,
      tick: dt => timedTick(direct, direct.tick, dt)
    });
  }
  const { width, height } = el('direct');
  stage.hidden = false;
  const setup = [...hosts];
  if (params.has('reverse')) setup.reverse();
  for (const { rt, canvas, requireOK } of setup) {
    requireOK(await rt.ccall('start_gpu', 'number', ['string', 'number', 'number', 'string'],
      [code, width, height, '#' + canvas], { async: true }));
    check(el(canvas).width === width && el(canvas).height === height, 'Canvas dimensions');
    const name = rt.UTF8ToString(rt._adapter_name());
    if (name) el('gpu').textContent += ' · SDL ' + name;
  }
  stage.className = 'ready';
  function setupDraw(direct, sdl, { rt, memory, requireOK }) {
    sdl.marks = new Float64Array(memory.buffer, rt._profile_marks(), 15);
    sdl.draw = async (timer, marks, validate = false) => {
      const ptr = requireOK(rt._map_output());
      try {
        check(timedTick(sdl, sdl.step, ptr) === count, sdl.id + ' mapped count');
        if (validate) compare(new Uint8Array(memory.buffer, ptr, size), direct.bytes, sdl.id + ' mapped output');
      } finally {
        rt._unmap_output();
      }
      if (marks) marks[9] = performance.now();
      requireOK(await rt.ccall('submit', 'number', ['number', 'number', 'number'],
        [count, timer?.slot ?? -1, marks ? 1 : 0], { async: true }));
    };
  }

  for (const [direct, ...renderers] of pairs) {
    direct.marks = new Float64Array(10);
    renderers.forEach((sdl, i) => setupDraw(direct, sdl, hosts[i]));
  }

  async function verifyFrames() {
    for (const [direct, ...renderers] of pairs) {
      await nextFrame();
      direct.draw();
      const first = pixels(el('direct'));
      check(first.some((v, i) => i % 4 === 0 && v > 100), 'Blank image');
      for (const [i, sdl] of renderers.entries()) {
        await sdl.draw(undefined, undefined, true);
        compare(pixels(el(hosts[i].canvas)), first, sdl.id + ' rendered pixels');
      }
    }
    compare(directScript.bytes, expected, 'Scripted vs. unscripted frame');
  }

  await verifyFrames();
  el('status').textContent = 'Timing paired draws with and without stage probes…';
  await rounds(pairs, 20, async (path, i, mode, trace, first) => {
    if (gpuError) throw gpuError;
    const marks = trace ? path.marks : undefined;
    const start = performance.now();
    await path.draw(undefined, marks);
    const end = performance.now();
    if (i < 0) return;
    if (trace) {
      recordProfile(path, path !== pairs[mode][0], start, end, first);
    } else {
      const elapsed = (end - start) * 1000;
      path.frames.push(elapsed);
      path.inFrame.push(path.lastTick);
      path.render.push(elapsed - path.lastTick);
    }
  }, true);
  showProfiles(pairs, label);
  for (const path of paths) {
    report(path.id, 3, path.frames);
    const cells = el(path.id).cells;
    cells[6].textContent = percentile(path.inFrame).toFixed(1);
    cells[7].textContent = percentile(path.render).toFixed(1);
  }
  el('effects').textContent = 'Median paired change through submission · SDL vs. direct '
    + difference(sdlWat, directWat) + ' with WAT and ' + difference(sdlScript, directScript)
    + ' with Luaua. Adding Luaua changed direct by ' + difference(directScript, directWat)
    + ' and SDL by ' + difference(sdlScript, sdlWat) + '.';
  el('render').textContent = 'Excluding each frame’s measured tick, the median paired SDL difference was '
    + difference(sdlWat, directWat, 'render') + ' with WAT and '
    + difference(sdlScript, directScript, 'render') + ' with Luaua.';
  if (comparing) {
    el('effects').textContent = 'Median paired change excluding the tick · ' + label + ' minus stock SDL '
      + difference(pairs[0][2], sdlWat, 'render') + ' with WAT and '
      + difference(pairs[1][2], sdlScript, 'render') + ' with Luaua.';
    el('render').textContent = label + ' minus direct WebGPU '
      + difference(pairs[0][2], directWat, 'render') + ' with WAT and '
      + difference(pairs[1][2], directScript, 'render') + ' with Luaua.';
  }
  el('status').textContent = 'Measuring GPU render passes…';
  el('gpu').textContent += ' · ' + await timeGPU(device, pairs, hosts);
  if (comparing) {
    for (const { rt, requireOK } of hosts) {
      requireOK(await rt.ccall('check_fences', 'number', [], [], { async: true }));
      requireOK(await rt.ccall('check_resize', 'number', [], [], { async: true }));
    }
  }
  await verifyFrames();
  await device.queue.onSubmittedWorkDone();
  await nextFrame();
  if (gpuError) throw gpuError;
  finish('pass', 'Passed · All paths matched on packed bytes, shader readback and rendered pixels.');
}

main().catch(fail);
