// One import-free processor per caller. Copy the result and its locations
// before the next expansion resets the fixed Wasm workspace.
export async function createProcessor(url = new URL('./macro.wasm', import.meta.url)) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Cannot load macro.wasm (HTTP ' + response.status + ')');
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
  const w = instance.exports;
  const memory = new Uint8Array(w.memory.buffer);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  return function expand(files) {
    function trace(loc) {
      const result = [];
      for (; loc; loc = w.caller(loc)) {
        result.push({ file: files[w.file_index(loc)].name, line: w.line_number(loc) });
      }
      return result;
    }

    w.reset();
    for (const { text } of files) {
      const capacity = w.input_capacity();
      const bytes = encoder.encode(text.slice(0, capacity + 1));
      memory.set(bytes.subarray(0, capacity), w.input_ptr());
      w.add_source(bytes.length);
      if (w.error_code()) break;
    }
    const length = w.expand();
    const code = w.error_code();
    if (code) {
      const stack = trace(w.error_location());
      const { file, line } = stack[0];
      const column = w.error_column();
      const p = w.error_message();
      const detail = decoder.decode(memory.subarray(p, memory.indexOf(0, p)));
      const error = new Error(`${file}:${line}:${column}: M${code}: ${detail}`);
      throw Object.assign(error, { code, file, line, column, trace: stack });
    }
    const wat = decoder.decode(memory.subarray(w.output_ptr(), w.output_ptr() + length));
    const lines = Array.from({ length: w.line_count() }, (_, i) => trace(w.location(i)));
    return { wat, lines };
  };
}
