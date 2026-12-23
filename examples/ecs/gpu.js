import { Entity } from '../../entity.js';
import { check, compare, count, dt } from './check.js';

const echo = `
@group(0) @binding(0) var<storage, read> data: array<Entity>;
@group(0) @binding(1) var<storage, read_write> words: array<vec4u>;

@compute @workgroup_size(64)
fn verify(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&data)) { return; }
  let e = data[i];
  words[i * 2u] = bitcast<vec4u>(vec4f(e.position, e.health));
  words[i * 2u + 1u] = vec4u(bitcast<vec3u>(e.velocity), e.id);
}`;

function bind(device, pipeline, ...buffers) {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
  });
}

// All fixtures have already passed independent CPU reference checks.
// Readback is confined to this validation pass.
export async function verifyGPU(device, struct, fixtures) {
  const module = device.createShaderModule({ code: struct + echo });
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto', compute: { module, entryPoint: 'verify' }
  });
  for (const fixture of fixtures) {
    const size = fixture.byteLength;
    const U = GPUBufferUsage;
    const input = device.createBuffer({ size, usage: U.STORAGE | U.COPY_DST });
    const output = device.createBuffer({ size, usage: U.STORAGE | U.COPY_SRC });
    const readback = device.createBuffer({ size, usage: U.COPY_DST | U.MAP_READ });
    try {
      device.queue.writeBuffer(input, 0, fixture);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(device, pipeline, input, output));
      pass.dispatchWorkgroups(Math.ceil(size / Entity.stride / 64));
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, size);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      compare(new Uint8Array(readback.getMappedRange()), fixture, 'WGSL readback');
      readback.unmap();
    } finally {
      input.destroy();
      output.destroy();
      readback.destroy();
    }
  }
}

export async function renderer(device, canvas, code, w) {
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format });
  const module = device.createShaderModule({ code });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'particle' },
    fragment: {
      module, entryPoint: 'color',
      targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: {} } }]
    }
  });
  const storage = device.createBuffer({
    size: count * Entity.stride, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const group = bind(device, pipeline, storage);
  const ptr = w.output_ptr() >>> 0;
  const memory = w.memory.buffer;
  return function draw(timer, marks) {
    const n = w.tick(dt);
    check(n === count, 'Live record count');
    if (marks) marks[0] = performance.now();
    device.queue.writeBuffer(storage, 0, memory, ptr, n * Entity.stride);
    if (marks) marks[1] = performance.now();
    const encoder = device.createCommandEncoder();
    if (marks) marks[2] = performance.now();
    const target = context.getCurrentTexture().createView();
    if (marks) marks[3] = performance.now();
    const pass = encoder.beginRenderPass({
      timestampWrites: timer?.writes,
      colorAttachments: [{
        view: target, loadOp: 'clear', storeOp: 'store',
        clearValue: [0.035, 0.095, 0.12, 1]
      }]
    });
    if (marks) marks[4] = performance.now();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    if (marks) marks[5] = performance.now();
    pass.draw(6, n);
    if (marks) marks[6] = performance.now();
    pass.end();
    if (marks) marks[7] = performance.now();
    if (timer) timer.resolve(encoder);
    device.queue.submit([encoder.finish()]);
    if (marks) marks[8] = performance.now();
  };
}
