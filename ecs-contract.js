// Acceptance test for the next milestone. Pass a fresh instance's exports.
// The current layout-only module intentionally lacks these ECS operations.
// Each mutator returns 1 on success and 0 for a rejected operation.
export function checkEcs(w) {
  const ok = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const eq = (got, expected, label) =>
    ok(got === expected, label + ' expected ' + expected + ', got ' + got);
  const P = 1, V = 2, H = 4;
  eq(w.tick(0), 0, 'initial count');
  eq(w.destroy(0), 0, 'invalid handle');
  const a = w.create() >>> 0;
  const b = w.create() >>> 0;
  ok(a && b && a !== b, 'unique nonzero handles');
  eq(w.has(a, P), 0, 'new slot');
  eq(w.set_position(a, 1, 2, 3), 1, 'position A');
  eq(w.set_velocity(a, 2, -4, 0.5), 1, 'velocity A');
  eq(w.set_position(b, -1, -2, -3), 1, 'position B');
  eq(w.set_health(b, 20), 1, 'health B');
  eq(w.tick(0.5), 0, 'no complete render records');
  eq(w.set_health(a, 50), 1, 'health A');
  eq(w.set_velocity(b, 1, 1, 1), 1, 'velocity B');
  eq(w.has(a, P | V | H), 1, 'all required components');
  eq(w.tick(0.5), 2, 'two complete records');
  const ptr = w.output_ptr() >>> 0;
  eq(ptr % 16, 0, 'output alignment');
  ok(ptr + 16384 * 32 <= w.memory.buffer.byteLength, 'full output capacity');
  const records = new DataView(w.memory.buffer, ptr, 64);
  const reference = [
    [a, [3, -2, 3.5, 50, 2, -4, 0.5]],
    [b, [-0.5, -1.5, -2.5, 20, 1, 1, 1]]
  ].sort((x,y) => (x[0] & 0xffff) - (y[0] & 0xffff));
  reference.forEach(([id, values], i) => {
    values.forEach((n,j) => eq(records.getFloat32(i * 32 + 4 * j, true), n, 'field ' + j));
    eq(records.getUint32(i * 32 + 28, true), id, 'entity ID');
  });
  eq(w.remove(a, V), 1, 'remove velocity');
  eq(w.remove(a, V), 0, 'duplicate removal');
  eq(w.has(a, P | V), 0, 'filter after removal');
  eq(w.tick(1), 1, 'filtered record count');
  eq(w.destroy(a), 1, 'destroy A');
  eq(w.destroy(a), 0, 'duplicate destruction');
  const seen = new Set([b]);
  let replacement = 0;
  for (let i = 1; i < 16384; ++i) {
    const id = w.create() >>> 0;
    ok(id && !seen.has(id), 'allocation ' + i);
    seen.add(id);
    if ((id & 0xffff) === (a & 0xffff)) replacement = id;
  }
  ok(replacement && replacement !== a, 'fresh generation on slot reuse');
  eq(w.create(), 0, 'capacity limit');
  eq(w.set_health(a, 99), 0, 'stale mutation');
  eq(w.destroy(a), 0, 'stale destruction');
  eq(w.has(replacement, H), 0, 'no inherited health');
  eq(w.set_position(replacement, 4, 5, 6), 1, 'replacement still alive');
  eq(w.tick(0), 1, 'one complete record after reuse');
  return true;
}
