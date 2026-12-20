import { check, compare, count, dt, populate } from './check.js';
import { Entity } from '../../entity.js';

// Batch short calls so a coarse performance.now() clock can resolve them.
// Each percentile is over sample means, in microseconds per call.
export const samples = 101;
export const batch = 100;
const warmup = 500;

function measure(run, times) {
  const start = performance.now();
  for (let j = 0; j < batch; ++j) run();
  times.push(1000 * (performance.now() - start) / batch);
}

function percentiles(times) {
  times.sort((a, b) => a - b);
  return [0.50, 0.95].map(p => times[Math.ceil(p * samples) - 1]);
}

export function benchmark(fresh) {
  const split = populate(fresh);
  const original = populate(fresh);
  const fused = populate(fresh);
  const runs = {
    update: () => split.update(dt),
    pack: () => split.pack(),
    twoPass: () => original.tick_two_pass(dt),
    fused: () => fused.tick_fused(dt)
  };
  const times = { update: [], pack: [], twoPass: [], fused: [] };
  for (const run of Object.values(runs)) {
    for (let i = 0; i < warmup; ++i) run();
  }
  for (let i = 0; i < samples; ++i) {
    measure(runs.update, times.update);
    measure(runs.pack, times.pack);
    // Alternate which tick goes first to balance short-term timing drift.
    const first = i % 2 ? 'fused' : 'twoPass';
    const second = i % 2 ? 'twoPass' : 'fused';
    measure(runs[first], times[first]);
    measure(runs[second], times[second]);
  }

  // Compare the final timed outputs before any repacking can hide a mismatch.
  const view = w => new Uint8Array(w.memory.buffer, w.output_ptr() >>> 0, count * Entity.stride);
  compare(view(fused), view(original), 'Fused vs. two-pass benchmark');
  compare(view(original), view(split), 'Two-pass vs. separate phases');
  check(runs.twoPass() === count && runs.fused() === count, 'Benchmark record counts');
  return Object.fromEntries(Object.entries(times).map(([key, values]) => [key, percentiles(values)]));
}
