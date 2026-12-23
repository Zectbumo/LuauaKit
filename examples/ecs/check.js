import { Entity } from '../../entity.js';

export const count = 10000;
export const dt = Math.fround(1 / 60);
export const seed = 0x12345678;
const steps = 12;

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function populate(fresh) {
  const w = fresh();
  check(w.populate(seed) === count, 'Population failed');
  return w;
}

function bytes(w, n) {
  return new Uint8Array(w.memory.buffer, w.output_ptr() >>> 0, n * Entity.stride);
}

// The reference uses fixed offsets and rounds both f32 operations separately.
function reference(steps) {
  const data = new DataView(new ArrayBuffer(320000));
  let state = seed;
  function sample() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state >>> 16) / 65536;
  }
  const f = Math.fround;
  for (let i = 0; i < 10000; ++i) {
    const p = [sample(), sample(), sample()];
    const v = [(sample() + 1) / 16, (sample() - 0.5) / 32, (sample() - 0.5) / 32];
    for (let j = 0; j < 3; ++j) {
      for (let t = 0; t < steps; ++t) p[j] = f(p[j] + f(v[j] * dt));
      data.setFloat32(i * 32 + j * 4, p[j], true);
      data.setFloat32(i * 32 + 16 + j * 4, v[j], true);
    }
    data.setFloat32(i * 32 + 12, sample() * 100, true);
    data.setUint32(i * 32 + 28, 0x10000 + i, true);
  }
  return new Uint8Array(data.buffer);
}

export function compare(actual, expected, label) {
  check(actual.length === expected.length, label + ' length');
  const bad = actual.findIndex((b, i) => b !== expected[i]);
  check(bad === -1, label + ' mismatch at byte ' + bad);
}

export function checkReplay(fresh) {
  const run = () => {
    const w = populate(fresh);
    const memory = w.memory.buffer;
    for (let t = 0; t < steps; ++t) check(w.tick(dt) === count, 'Tick count');
    check(w.memory.buffer === memory && memory.byteLength === 17 * 65536, 'Memory changed');
    return bytes(w, count);
  };
  const first = run();
  compare(first, reference(steps), 'Seeded simulation');
  compare(run(), first, 'Repeated simulation');
  return first;
}

export function checkTicks(fresh, referenceBytes) {
  const original = populate(fresh);
  const fused = populate(fresh);
  function step(expected) {
    check(original.tick_two_pass(dt) === expected, 'Two-pass count');
    check(fused.tick_fused(dt) === expected, 'Fused count');
    compare(bytes(fused, expected), bytes(original, expected), 'Tick outputs');
  }
  for (let i = 0; i < steps; ++i) step(count);
  compare(bytes(fused, count), referenceBytes, 'Tick vs. replay');
  const fixtures = [original, fused].map(w => bytes(w, count).slice());

  // Leave holes in the output and then restore membership. Missing Health
  // must allow motion, while missing Velocity must freeze the position.
  for (const w of [original, fused]) {
    check(w.remove(0x10000, 4) && w.remove(0x10001, 2), 'Remove components');
    check(w.destroy(0x10002) && w.remove(0x1270f, 1), 'Remove slots from output');
  }
  step(count - 4);
  for (const w of [original, fused]) {
    check(w.set_health(0x10000, 50) && w.set_velocity(0x10001, 1, 2, 3), 'Restore components');
    const id = w.create() >>> 0;
    check(id === 0x20002 && w.set_position(id, 1, 2, 3) &&
      w.set_velocity(id, -1, 0, 1) && w.set_health(id, 20), 'Recycled slot');
  }
  step(count - 1);
  compare(new Uint8Array(fused.memory.buffer), new Uint8Array(original.memory.buffer), 'World state');
  return fixtures;
}

// Reach high generations through the public lifecycle.
export function highIds(w) {
  function recycle(id, generation) {
    for (let i = 1; i < generation; ++i) {
      check(w.destroy(id) === 1, 'Destroy during reuse');
      id = w.create() >>> 0;
    }
    return id;
  }
  const a = recycle(w.create() >>> 0, 0xffff);
  const b = recycle(w.create() >>> 0, 0x8000);
  w.set_position(a, 1, 2, 3);
  w.set_health(a, 50);
  w.set_velocity(a, 2, -4, 0.5);
  w.set_position(b, -1, -2, -3);
  w.set_health(b, 20);
  w.set_velocity(b, 1, 1, 1);
  check(w.remove(a, 1) === 1 && w.remove(a, 1) === 0, 'Remove position once');
  check(w.has(a, 6) === 1 && w.has(a, 1) === 0, 'Independent membership');
  check(w.tick(0) === 1, 'Position filter');
  const single = new DataView(w.memory.buffer, w.output_ptr() >>> 0, 32);
  check(single.getUint32(28, true) === b, 'Survivor packed at output start');
  check(w.set_position(a, 1, 2, 3) === 1, 'Restore position');
  check(w.tick(0.5) === 2, 'High-ID count');
  const expected = new DataView(new ArrayBuffer(64));
  [
    0x40000000, 0x00000000, 0x40500000, 0x42480000,
    0x40000000, 0xc0800000, 0x3f000000, 0xffff0000,
    0xbf000000, 0xbfc00000, 0xc0200000, 0x41a00000,
    0x3f800000, 0x3f800000, 0x3f800000, 0x80000001
  ].forEach((word, i) => expected.setUint32(i * 4, word, true));
  const actual = bytes(w, 2);
  compare(actual, new Uint8Array(expected.buffer), 'High-ID words');
  return actual;
}
