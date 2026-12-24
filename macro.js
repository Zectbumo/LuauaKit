// One sandbox per expansion. Copy the result before the next reset.
import createRuntime from './macro-runtime.js';

export async function createProcessor(url = new URL('./macro.wasm', import.meta.url)) {
  const w = await createRuntime({ locateFile: () => String(url) });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  return function expand(files) {
    let code = w._reset();
    for (const { text } of files) {
      if (code) break;
      const limit = w._input_capacity() + 1;
      const bytes = encoder.encode(text.slice(0, limit)).subarray(0, limit);
      w.HEAPU8.set(bytes, w._input_ptr());
      code = w._add_source(bytes.length);
    }
    if (!code) code = w._expand();

    const p = w._output_ptr();
    const result = decoder.decode(w.HEAPU8.subarray(p, p + w._output_length()));
    if (code < 0) throw new Error(result);
    // Each trace contains (line, file index) pairs, then a zero sentinel.
    const lines = [];
    let i = w._locations() >>> 2;
    const end = i + w._location_count();
    while (i < end) {
      const trace = [];
      while (w.HEAPU32[i]) {
        const line = w.HEAPU32[i++];
        const file = files[w.HEAPU32[i++]].name;
        trace.push({ file, line });
      }
      ++i;
      lines.push(trace);
    }
    if (code) {
      const trace = lines[0];
      const { file, line } = trace[0];
      const column = w._error_column();
      const error = new Error(`${file}:${line}:${column}: M${code}: ${result}`);
      throw Object.assign(error, { code, file, line, column, trace });
    }
    return { wat: result, lines };
  };
}
