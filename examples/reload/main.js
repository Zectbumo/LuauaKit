import { attach } from '../../reload.js';
import { Counter } from './state.js';
import { checkReload } from './check.js';

const el = id => document.getElementById(id);
async function load(name) {
  const response = await fetch('./' + name + '.wasm', { cache: 'no-store' });
  if (!response.ok) throw new Error('Cannot load ' + name + '.wasm. Run make reload.');
  return new Uint8Array(await response.arrayBuffer());
}

async function demo() {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const view = new DataView(memory.buffer);
  const base = 0, scratch = 4096;
  const session = await attach(await load('v1'), memory);
  session.current.exports.initialize(base); // Cold start only.
  let step = session.current.exports.step;
  let version = 'v1';

  function tick() {
    const total = step(base, scratch);
    el('total').textContent = total >>> 0;
    el('ticks').textContent = view.getUint32(base + Counter.ticks, true);
    el('delta').textContent = '+' + view.getUint32(scratch, true);
    el('active').textContent = version;
  }

  function log(status, message) {
    const row = document.createElement('li');
    const label = document.createElement('b');
    label.textContent = status;
    row.append(label, message);
    const events = el('events');
    events.prepend(row);
    if (events.children.length > 6) events.lastChild.remove();
  }

  // This is also the entry point for a host's rebuild notification.
  async function replace(name) {
    el('controls').disabled = true;
    let before, ticks;
    try {
      const bytes = name === 'broken' ? (await load('v2')).subarray(0, 7) : await load(name);
      const commit = await session.prepare(bytes);
      // The previous function stays live while the file loads and compiles.
      await new Promise(requestAnimationFrame);
      before = view.getUint32(base + Counter.total, true);
      ticks = view.getUint32(base + Counter.ticks, true);
      step = commit().exports.step;
    } catch (error) {
      const reason = error instanceof WebAssembly.CompileError ? 'Invalid Wasm binary' : error.message;
      log('Rejected', reason + '. ' + version + ' continues running.');
      return;
    } finally {
      el('controls').disabled = false;
    }
    // Execution after commit is application code, outside reload recovery.
    version = name;
    tick();
    log('Loaded ' + name, `Kept ${ticks} ticks. First update moved the total from ${before} to ${el('total').textContent}.`);
  }

  log('Started v1', 'Initialized the total to 100 in host memory.');
  tick();
  setInterval(tick, 200);
  el('controls').disabled = false;
  for (const button of el('controls').querySelectorAll('button')) {
    button.onclick = () => replace(button.value);
  }
}

async function main() {
  await demo();
  const { rejected, ticks } = await checkReload(load);
  el('checks').textContent = `Passed · ${ticks} updates across four instances. All ${rejected} invalid builds left memory unchanged.`;
  document.body.dataset.status = 'pass';
}

main().catch(error => {
  el('checks').textContent = 'Failed · ' + error.message;
  document.body.dataset.status = 'fail';
});
