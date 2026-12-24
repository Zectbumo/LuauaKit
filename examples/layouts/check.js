import * as expected from './expected.js';

// Independent scalar kinds in field order. The golden JS supplies byte offsets.
// Two elements of each type exercise array stride as well as member alignment.
const fields = {
  Sprite: { id: 'u', origin: 'fff', scale: 'f', tint: 'ffff', uv: 'ff' },
  Tile: { id: 'i', grid: 'ii', extent: 'uu' },
  Cluster: { start: 'iii', mask: 'uuu', lower: 'iiii', upper: 'uuuu' },
  Counter: { id: 'u', change: 'i', weight: 'f' }
};

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function asset(ext) {
  const response = await fetch('./records.' + ext);
  check(response.ok, 'Missing records.' + ext + '. Run make layouts.');
  return response;
}

function exercise(w, layouts) {
  const inputs = [], bindings = [], writes = [], words = [];
  for (const [name, members] of Object.entries(fields)) {
    const layout = expected[name];
    check(Object.isFrozen(layouts[name]) && Object.keys(layout).every(
      key => layouts[name][key] === layout[key]), name + ' offsets');
    const binding = inputs.length;
    bindings.push(`@group(0) @binding(${binding}) var<storage, read> src${binding}: array<${name}>;`);
    const actual = new Uint8Array(w.memory.buffer, 0, 2 * layout.stride).fill(0xaa);
    const reference = new Uint8Array(actual.length).fill(0xaa);
    const view = new DataView(reference.buffer);
    for (let row = 0; row < 2; ++row) {
      const base = row * layout.stride;
      for (const [field, kinds] of Object.entries(members)) {
        const values = Array.from(kinds, (kind, lane) => {
          const index = words.length;
          const value = kind === 'f' ? -index - 0.25 : kind === 'i' ? -1000 - index : 0x80000000 + index;
          const offset = base + layout[field] + 4 * lane;
          if (kind === 'f') view.setFloat32(offset, value, true);
          else view.setUint32(offset, value, true);
          words.push(view.getUint32(offset, true));
          const member = `src${binding}[${row}].${field}` + (kinds.length > 1 ? `[${lane}]` : '');
          writes.push(`  result[${index}] = bitcast<u32>(${member});`);
          return value;
        });
        w[`set_${name.toLowerCase()}_${field}`](base, ...values);
      }
    }
    const bad = actual.findIndex((v, i) => v !== reference[i]);
    check(bad === -1, name + ' differs at byte ' + bad);
    inputs.push(actual.slice());
  }
  bindings.push(`@group(0) @binding(${inputs.length}) var<storage, read_write> result: array<u32>;`);
  return { inputs, words, shader: bindings.join('\n') +
    '\n@compute @workgroup_size(1) fn verify() {\n' + writes.join('\n') + '\n}' };
}

async function readback(device, code, inputs, words) {
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code });
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto', compute: { module, entryPoint: 'verify' }
  });
  const U = GPUBufferUsage;
  const buffers = inputs.map(data => {
    const buffer = device.createBuffer({ size: data.length, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  });
  const size = 4 * words.length;
  const output = device.createBuffer({ size, usage: U.STORAGE | U.COPY_SRC });
  const read = device.createBuffer({ size, usage: U.COPY_DST | U.MAP_READ });
  buffers.push(output);
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, read, 0, size);
  device.queue.submit([encoder.finish()]);
  const error = await device.popErrorScope();
  if (error) throw error;
  await read.mapAsync(GPUMapMode.READ);
  const result = new DataView(read.getMappedRange());
  words.forEach((word, i) => check(result.getUint32(4 * i, true) === word, 'GPU word ' + i));
  read.unmap();
}

export async function checkExample(generate, source, report) {
  // Exercise recovery on one instance. Never evaluate edits to the live preview.
  let error;
  try { generate('struct Bad { id: u32,\n  id: f32 }', 'js'); }
  catch (e) { error = e; }
  check(error?.code === 11 && error.line === 2 && error.column === 3, 'Duplicate diagnostic');
  const encoder = new TextEncoder();
  const modes = ['wat', 'js', 'wgsl', 'stores', 'state', 'luaua'];
  for (const mode of modes) {
    const built = new Uint8Array(await (await asset(mode === 'luaua' ? 'luau' : mode)).arrayBuffer());
    const generated = encoder.encode(generate(source, mode));
    check(built.length === generated.length && built.every((b, i) => b === generated[i]),
      'CLI and browser differ for ' + mode);
  }
  report('generator', 'pass', modes.length + ' outputs match the CLI');
  const { instance } = await WebAssembly.instantiate(await (await asset('wasm')).arrayBuffer());
  const { inputs, shader, words } = exercise(instance.exports, await import('./records.js'));
  report('cpu', 'pass', '8 records and padding');
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return report('gpu', 'skip', 'No WebGPU adapter');
  const device = await adapter.requestDevice();
  try {
    await readback(device, generate(source, 'wgsl') + shader, inputs, words);
    report('gpu', 'pass', words.length + ' words match');
  } finally {
    device.destroy();
  }
}
