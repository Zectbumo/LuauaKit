// Run against the actual built modules on a separate memory from the live demo.
import { attach } from '../../reload.js';
import { Counter } from './state.js';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function rejects(action, pattern) {
  try {
    await action();
  } catch (error) {
    if (pattern.test(String(error))) return;
    throw error;
  }
  throw new Error('Expected rejection for ' + pattern);
}

export async function checkReload(load) {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const buffer = memory.buffer;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const scratch = 4096;
  bytes.fill(0xa5);
  const v1 = await load('v1');
  const v2 = await load('v2');
  const session = await attach(v1, memory);
  const first = session.current;
  check(bytes.every(b => b === 0xa5), 'Attachment wrote to memory');
  first.exports.initialize(0);
  check(first.exports.step(0, scratch) === 101, 'Cold start');

  // Changes made between prepare and commit must also survive.
  const input = new Uint8Array(v2);
  const pending = session.prepare(input);
  input.fill(0); // Reusing the fetch buffer cannot change the inspected code.
  const swap = await pending;
  check(session.current === first && first.exports.step(0, scratch) === 102, 'Early switch');
  const second = swap();
  check(second !== first && session.current === second, 'Instance switch');
  check(memory.buffer === buffer && view.getUint32(Counter.total, true) === 102, 'State lost');
  check(second.exports.step(0, scratch) === 107, 'First call after switch');
  check(view.getUint32(Counter.ticks, true) === 3 && view.getUint32(scratch, true) === 5, 'Step result');
  await rejects(swap, /Stale/);

  const cases = [
    ['reordered', /Incompatible layout/],
    ['abi', /Incompatible ABI/],
    ['signature', /Incompatible signatures/],
    ['start', /Start functions/],
    ['active', /Active data/],
    ['trap', /RuntimeError/],
    ['truncated', /CompileError/]
  ];
  for (const [name, expected] of cases) {
    const candidate = name === 'truncated' ? v2.subarray(0, 7) : await load(name);
    const before = bytes.slice(); // Test-only snapshot, including padding and scratch.
    const value = view.getUint32(Counter.total, true);
    await rejects(() => session.prepare(candidate), expected);
    check(session.current === second && memory.buffer === buffer, name + ' changed instance or buffer');
    check(bytes.every((b, i) => b === before[i]), name + ' altered memory');
    check(session.current.exports.step(0, scratch) === value + 5, name + ' stopped old instance');
  }

  // Overlapping notifications cannot roll the application back.
  const [stale, latest] = await Promise.all([session.prepare(v2), session.prepare(v1)]);
  await rejects(stale, /Stale/);
  const value = view.getUint32(Counter.total, true);
  const third = latest();
  check(third !== first && third.exports.step(0, scratch) === value + 1, 'Recovery');
  const warm = await attach(v2, memory);
  check(warm.current.exports.step(0, scratch) === value + 6, 'Warm attachment');
  check(view.getUint32(Counter.ticks, true) === cases.length + 5 && view.getUint32(scratch, true) === 5, 'Final state');
  check(bytes[Counter.stride] === 0xa5 && bytes[bytes.length - 1] === 0xa5, 'Guard bytes');
  return { rejected: cases.length, ticks: view.getUint32(Counter.ticks, true) };
}
