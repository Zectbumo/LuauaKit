// Fixed IEEE 754 and integer bit patterns, independent of generated offsets.
const expected = [
  0x3f800000, 0xc0000000, 0x40600000, 0x42c80000,
  0x3e800000, 0xbf000000, 0x41000000, 0x80000001,
  0xc1800000, 0x40000000, 0x3e000000, 0x422a0000,
  0x40400000, 0x40800000, 0xc0a00000, 0xfedcba98
];
const records = [
  [[1, -2, 3.5], 100, [0.25, -0.5, 8], 0x80000001],
  [[-16, 2, 0.125], 42.5, [3, 4, -5], 0xfedcba98]
];
const check = (ok, message) => { if (!ok) throw new Error(message); };
let stage = 'build';
function report(state, label, detail) {
  const row = document.getElementById(stage);
  const tag = row.querySelector('span');
  tag.className = state;
  tag.textContent = label;
  row.querySelector('p').textContent = detail;
}
function finish(status, message) {
  document.getElementById('summary').textContent = message;
  document.body.dataset.status = status;
}
async function get(name) {
  const response = await fetch(name);
  check(response.ok, name + ' returned HTTP ' + response.status);
  return response;
}
function verify(view) {
  expected.forEach((word, i) => {
    const got = view.getUint32(4 * i, true);
    check(got === word, 'Word ' + i + ' expected 0x' + word.toString(16) +
      ' but got 0x' + got.toString(16));
  });
}

async function test() {
  const { instance: gen } = await WebAssembly.instantiate(await (await get('./layout.wasm')).arrayBuffer());
  const defs = gen.exports;
  check(defs.check_padding() === 32, 'Internal or tail padding is wrong');
  for (const [kind, ext] of ['wat', 'js', 'wgsl'].entries()) {
    const length = defs.generate(kind);
    const generated = new Uint8Array(defs.memory.buffer, 4096, length);
    const file = new Uint8Array(await (await get('./entity.' + ext)).arrayBuffer());
    check(length === file.length && generated.every((b,i) => b === file[i]),
      'Browser output differs from entity.' + ext);
  }
  report('pass', 'Pass', 'WAT, JavaScript and WGSL match the command-line output byte for byte.');
  stage = 'layout';
  const { Entity } = await import('./entity.js');
  const layout = { position: 0, health: 12, velocity: 16, id: 28, stride: 32, align: 16 };
  for (const [name, value] of Object.entries(layout)) {
    check(Entity[name] === value, name + ' expected ' + value + ' but got ' + Entity[name]);
  }
  report('pass', 'Pass', 'Position 0 · Health 12 · Velocity 16 · ID 28 (bytes)');

  stage = 'cpu';
  const { instance } = await WebAssembly.instantiate(await (await get('./entity.wasm')).arrayBuffer());
  const wasm = instance.exports;
  records.forEach(([position, health, velocity, id], i) => {
    const ptr = i * Entity.stride;
    wasm.set_position(ptr, ...position);
    wasm.set_health(ptr, health);
    wasm.set_velocity(ptr, ...velocity);
    wasm.set_id(ptr, id);
  });
  const bytes = new Uint8Array(wasm.memory.buffer, 0, 64);
  const view = new DataView(bytes.buffer, 0, bytes.length);
  verify(view);
  records.forEach(([position, health, velocity, id], i) => {
    const ptr = i * Entity.stride;
    const f32 = offset => view.getFloat32(ptr + offset, true);
    const match = (vec, offset) => vec.every((n, j) => n === f32(offset + j * 4));
    check(match(position, Entity.position) && match(velocity, Entity.velocity) &&
      health === f32(Entity.health) && id === view.getUint32(ptr + Entity.id, true),
      'Decoded values differ for entity ' + i);
  });
  report('pass', 'Pass', 'Both records decoded correctly. All 16 words match the reference.');

  stage = 'gpu';
  const struct = await (await get('./entity.wgsl')).text();
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) {
    report('skip', 'Skipped', 'No WebGPU adapter is available. Use a WebGPU browser in a secure context.');
    return finish('cpu-only', 'CPU checks passed. GPU layout remains unverified.');
  }
  const device = await adapter.requestDevice();
  try {
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ code: struct + `
@group(0) @binding(0) var<storage, read> data: array<Entity>;
@group(0) @binding(1) var<storage, read_write> words: array<u32>;
@compute @workgroup_size(1)
fn echo(@builtin(global_invocation_id) gid: vec3u) {
  let e = data[gid.x];
  let i = gid.x * 8u;
  for (var k = 0u; k < 3u; k++) {
    words[i + k] = bitcast<u32>(e.position[k]);
    words[i + 4u + k] = bitcast<u32>(e.velocity[k]);
  }
  words[i + 3u] = bitcast<u32>(e.health);
  words[i + 7u] = e.id;
}` });
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module, entryPoint: 'echo' }
    });
    const U = GPUBufferUsage;
    const buffer = usage => device.createBuffer({ size: bytes.length, usage });
    const input = buffer(U.STORAGE | U.COPY_DST);
    const output = buffer(U.STORAGE | U.COPY_SRC);
    const readback = buffer(U.COPY_DST | U.MAP_READ);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [input, output].map((buffer, binding) => ({ binding, resource: { buffer } }))
    });
    device.queue.writeBuffer(input, 0, bytes);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(records.length);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, bytes.length);
    device.queue.submit([encoder.finish()]);
    const error = await device.popErrorScope();
    if (error) throw error;
    await readback.mapAsync(GPUMapMode.READ);
    verify(new DataView(readback.getMappedRange()));
    readback.unmap();
    report('pass', 'Pass', 'The shader read each field. All 16 returned words match bit for bit.');
    finish('pass', 'All four checks passed.');
  } finally {
    device.destroy();
  }
}

test().catch(error => {
  report('fail', 'Failed', error.message || String(error));
  document.querySelectorAll('article span:not([class])').forEach(tag => tag.textContent = 'Skipped');
  finish('fail', 'A check failed. See details below.');
});
