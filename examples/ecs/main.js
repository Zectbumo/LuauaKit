import { checkEcs } from '../../ecs-contract.js';
import { Entity } from '../../entity.js';
import { check, checkReplay, checkTicks, count, highIds, populate } from './check.js';
import { benchmark, batch, samples } from './bench.js';
import { renderer, verifyGPU } from './gpu.js';

const el = id => document.getElementById(id);
const stage = document.querySelector('.stage');
const bytes = size => size.toLocaleString('en-US') + ' B';
let frame;
let active = 'cpu';

function report(id, state) {
  const label = el(id).querySelector('span');
  label.className = state;
  label.textContent = { pass: 'Pass', fail: 'Fail', skip: 'Skipped' }[state];
}

function finish(status, message, detail) {
  document.body.dataset.status = status;
  el('summary').className = status === 'cpu-only' ? 'skip' : status;
  el('summary').textContent = message;
  el('detail').textContent = detail;
}

function fail(error, row = active) {
  cancelAnimationFrame(frame);
  el('toggle').disabled = true;
  if (row) report(row, 'fail');
  for (const pending of document.querySelectorAll('.check span:not([class])')) {
    report(pending.parentElement.id, 'skip');
  }
  finish('fail', 'Check failed', error.message || String(error));
}

async function get(path) {
  const response = await fetch(path);
  check(response.ok, path + ' returned HTTP ' + response.status);
  return response;
}

function measure(fresh) {
  el('run').disabled = true;
  el('method').textContent = 'Measuring 10,000 entities…';
  try {
    const results = benchmark(fresh);
    for (const [id, pair] of Object.entries(results)) {
      pair.forEach((value, i) => el(id).cells[i + 1].textContent = value.toFixed(1));
    }
    el('method').textContent = `${samples} samples × ${batch} calls per phase. Each sample averages CPU time per call.`;
  } catch (error) {
    el('method').textContent = 'Benchmark failed. ' + error.message;
    throw error;
  } finally {
    el('run').disabled = false;
  }
}

function animate(draw) {
  function next() {
    try {
      draw();
      frame = requestAnimationFrame(next);
    } catch (error) {
      fail(error);
    }
  }
  function play(running) {
    el('toggle').textContent = running ? 'Pause' : 'Resume';
    if (running) frame = requestAnimationFrame(next);
    else cancelAnimationFrame(frame);
  }
  el('toggle').disabled = false;
  el('toggle').onclick = () => play(el('toggle').textContent === 'Resume');
  play(!matchMedia('(prefers-reduced-motion: reduce)').matches);
}

async function main() {
  const module = await WebAssembly.compile(await (await get('./ecs.wasm')).arrayBuffer());
  const fresh = () => new WebAssembly.Instance(module).exports;
  checkEcs(fresh());
  report('cpu', 'pass');
  active = 'repeat';
  const replay = checkReplay(fresh);
  report('repeat', 'pass');
  active = 'parity';
  const outputs = checkTicks(fresh, replay);
  report('parity', 'pass');
  active = 'ids';
  const pair = highIds(fresh());
  report('ids', 'pass');

  active = null;
  const world = populate(fresh);
  const selected = world.tick === world.tick_fused ? 'fused' : 'twoPass';
  el(selected).cells[0].append(' · live');
  el(selected).style.fontWeight = 'bold';
  el('memory').textContent = bytes(world.memory.buffer.byteLength);
  el('packed').textContent = bytes(replay.byteLength);
  const browser = navigator.userAgent.match(/(?:Edg|Firefox|Chrome|Version)\/\d+/g)?.pop();
  el('system').textContent = browser?.replace('/', ' ') || navigator.userAgent;
  el('summary').textContent = 'Running CPU benchmark…';
  measure(fresh);
  el('run').onclick = () => {
    try { measure(fresh); }
    catch (error) { fail(error, null); }
  };

  active = 'gpu';
  el('summary').textContent = 'Checking WebGPU…';
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) {
    report('gpu', 'skip');
    el('upload').textContent = 'Skipped';
    return finish('cpu-only', 'CPU checks passed', 'No WebGPU adapter available. Rendering and readback skipped.');
  }
  const info = adapter.info || {};
  const name = info.description || [info.vendor, info.architecture].filter(Boolean).join(' ').toUpperCase();
  const fallback = info.isFallbackAdapter ?? adapter.isFallbackAdapter;
  const type = fallback || /swiftshader|llvmpipe|warp/i.test(name) ? 'Software' :
    fallback === false ? 'Hardware' : 'WebGPU';
  el('system').textContent += ` · ${type} adapter · ${name || 'Name unavailable'}`;
  const device = await adapter.requestDevice();
  device.lost.then(info => fail(new Error('WebGPU device lost. ' + info.message)));
  device.addEventListener('uncapturederror', event => fail(event.error));
  device.pushErrorScope('validation');
  const struct = await (await get('../../entity.wgsl')).text();
  await verifyGPU(device, struct, [pair, ...outputs]);
  const shader = await (await get('./flow.wgsl')).text();
  const draw = await renderer(device, document.querySelector('canvas'), struct + shader, world);
  stage.hidden = false;
  draw();
  const error = await device.popErrorScope();
  if (error) throw error;
  el('upload').textContent = bytes(count * Entity.stride);
  report('gpu', 'pass');
  finish('pass', 'All checks passed', 'WGSL matched both high-bit IDs and all 10,000 records from each tick implementation.');
  animate(draw);
}

main().catch(fail);
