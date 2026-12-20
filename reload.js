// Reloadable modules import one unshared memory32 and export functions
// and optionally that memory. No candidate code runs during attachment.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function marker(module, name) {
  const sections = WebAssembly.Module.customSections(module, 'wattoolkit.' + name);
  if (sections.length !== 1 || !sections[0].byteLength) {
    throw new Error('Expected one nonempty wattoolkit.' + name + ' section');
  }
  return utf8.decode(sections[0]);
}

// The engine validates the whole binary first. Read only the sections
// needed for instantiation safety and signatures missing from JS reflection.
// See WebAssembly Core Specification, Binary Format, Modules.
function inspect(bytes, module) {
  const imports = WebAssembly.Module.imports(module);
  if (imports.length !== 1 || imports[0].kind !== 'memory') {
    throw new Error('Reload requires exactly one import, a host memory');
  }

  let pos = 8, end = bytes.length;
  function take(n) {
    const start = pos;
    pos += n;
    if (pos > end) throw new Error('Unexpected end of Wasm section');
    return start;
  }
  const byte = () => bytes[take(1)];
  function uint() {
    let n = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = byte();
      n |= (b & 127) << shift;
      if (!(b & 128)) return n >>> 0;
    }
    throw new Error('Invalid Wasm integer');
  }
  function parameters() {
    const n = uint();
    const start = take(n);
    const types = bytes.subarray(start, pos);
    // Single-byte i32, i64, f32, f64, v128, funcref and externref only.
    if (!types.every(t => (t >= 0x7b && t <= 0x7f) || t === 0x70 || t === 0x6f)) {
      throw new Error('Unsupported Wasm value type');
    }
    return types.join(',');
  }

  const types = [], functions = [], exports = [];
  let memory;
  while (pos < bytes.length) {
    end = bytes.length;
    const id = byte();
    const length = uint();
    end = pos + length;
    if (end > bytes.length) throw new Error('Invalid Wasm section size');
    switch (id) {
      case 1: // Type
        for (let n = uint(); n; --n) {
          if (byte() !== 0x60) throw new Error('Expected simple Wasm function types');
          types.push(parameters() + '->' + parameters());
        }
        break;
      case 2: { // Import
        if (uint() !== 1) throw new Error('Unsupported import encoding');
        take(uint()); // Module name
        take(uint()); // Field name
        if (byte() !== 2) throw new Error('Expected a memory import');
        const flags = byte();
        if (flags > 1) throw new Error('Reload requires unshared memory32');
        memory = [imports[0].module, imports[0].name, uint(), flags ? uint() : null];
        break;
      }
      case 3: // No function imports, so these are also the function indices.
        for (let n = uint(); n; --n) functions.push(types[uint()]);
        break;
      case 5:
        if (uint()) throw new Error('Additional module-owned memory is unsupported');
        break;
      case 7: // Compare actual signatures independently of private function order.
        for (let n = uint(); n; --n) {
          const start = take(uint());
          const name = utf8.decode(bytes.subarray(start, pos));
          const kind = byte(), index = uint();
          if (kind !== 0 && kind !== 2) throw new Error('Only function and memory exports are supported');
          exports.push(JSON.stringify([name, kind === 2 ? 'memory' : functions[index]]));
        }
        break;
      case 8:
        throw new Error('Start functions are unsafe during reload');
      case 11: // Passive segments have no instantiation-time writes.
        for (let n = uint(); n; --n) {
          if (uint() !== 1) throw new Error('Active data segments are unsafe during reload');
          take(uint());
        }
        break;
      default:
        pos = end;
    }
    if (pos !== end) throw new Error('Unsupported Wasm section encoding');
  }
  if (!memory) throw new Error('Missing memory import');
  return {
    memory: JSON.stringify(memory),
    layout: marker(module, 'layout'),
    ABI: marker(module, 'abi'),
    signatures: JSON.stringify(exports.sort()),
    port: imports[0]
  };
}

async function compile(source) {
  if (!(source instanceof ArrayBuffer) && !ArrayBuffer.isView(source)) {
    throw new TypeError('Supply Wasm bytes so the module can be inspected');
  }
  // Snapshot the module bytes before awaiting compilation. The live linear
  // memory is never used as a staging area or copied by this loader.
  const bytes = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice()
    : new Uint8Array(source).slice();
  const module = await WebAssembly.compile(bytes);
  return { module, contract: inspect(bytes, module) };
}

// The host initializes fresh state explicitly after attach. Reattachment
// never invokes initialize, an attach hook or any other Wasm function.
export async function attach(source, memory) {
  const { module, contract } = await compile(source);
  const { port } = contract;
  const imports = { [port.module]: { [port.name]: memory } };
  let current = new WebAssembly.Instance(module, imports);
  let revision = 0;

  return Object.freeze({
    get current() { return current; },

    // Prepare asynchronously. Only the newest request may commit, once.
    async prepare(source) {
      const ticket = ++revision;
      const next = await compile(source);
      for (const key of ['memory', 'layout', 'ABI', 'signatures']) {
        if (contract[key] !== next.contract[key]) {
          throw new Error('Incompatible ' + key);
        }
      }
      const candidate = new WebAssembly.Instance(next.module, imports);
      // Call this synchronously at a host-controlled boundary between calls.
      return function commit() {
        if (ticket !== revision) throw new Error('Stale or already committed replacement');
        ++revision;
        current = candidate;
        return current;
      };
    }
  });
}
