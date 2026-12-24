// Create one generator per caller. Each result is copied before the next call.
export async function createGenerator(url = new URL('./layout.wasm', import.meta.url)) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Cannot load layout.wasm (HTTP ' + response.status + ')');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  const w = instance.exports;
  const memory = new Uint8Array(w.memory.buffer);
  const capacity = w.input_capacity();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const formats = ['wat', 'js', 'wgsl', 'stores', 'state', 'luaua'];

  return function generate(source, format) {
    // Bound the encoding work and signal excess input without writing past it.
    const bytes = encoder.encode(source.slice(0, capacity + 1));
    memory.set(bytes.subarray(0, capacity), w.input_ptr());
    const length = w.generate_schema(formats.indexOf(format), bytes.length);
    if (!length) {
      const p = w.error_message();
      const message = decoder.decode(memory.subarray(p, memory.indexOf(0, p)));
      const code = w.error_code(), line = w.error_line(), column = w.error_column();
      const error = new Error(`E${code} at ${line}:${column} — ${message}`);
      throw Object.assign(error, { code, line, column });
    }
    return decoder.decode(memory.subarray(w.output_ptr(), w.output_ptr() + length));
  };
}
