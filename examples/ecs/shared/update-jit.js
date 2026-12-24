// A deliberately narrow compiler for the loaded Luaua update closure.
// The VM supplies opcode names, operands, constants and immutable captures.
// No source text, precompiled update kernel or per-entity imports are used.
function requireOp(ok, insn) {
  if (!ok) throw new Error('Unsupported Luaua update at ' + (insn ? insn.pc + ' ' + insn.op : 'end'));
}

function leb(n) {
  const bytes = [];
  while (n >= 128) {
    bytes.push(128 | (n & 127));
    n >>>= 7;
  }
  return [...bytes, n];
}

function integer(n) {
  // The supported loop bounds and bit masks are nonnegative i32s.
  const bytes = leb(n);
  if (bytes.at(-1) & 64) {
    bytes[bytes.length - 1] |= 128;
    bytes.push(0);
  }
  return [0x41, ...bytes];
}

function moduleBytes(body, registers, packed) {
  const section = (id, bytes) => [id, ...leb(bytes.length), ...bytes];
  const name = s => [s.length, ...new TextEncoder().encode(s)];
  // Either one Fields pointer, or two pointers to records and flags.
  const params = packed ? [0x7f, 0x7f] : [0x7f];
  // Allocate one i32 and three f32 locals per bytecode register.
  const fn = [2, ...leb(1 + registers), 0x7f, ...leb(3 * registers), 0x7d,
    ...body, 0x0b];
  return new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, params.length, ...params, 1, 0x7f]),
    ...section(2, [1, ...name('env'), ...name('memory'), 2, 1, ...leb(1024), ...leb(1024)]),
    ...section(3, [1, 0]),
    ...section(7, [1, ...name('update'), 0, 0]),
    ...section(10, [1, ...leb(fn.length), ...fn])
  ]);
}

export function lowerUpdate({ registers, code, up, k, band }, count, record = null) {
  const out = [];
  const emit = (...bytes) => out.push(...bytes);
  const get = i => emit(0x20, ...leb(i));
  const set = i => emit(0x21, ...leb(i));
  const remaining = record ? 2 : 1;
  const scalar = r => remaining + 1 + r;
  const lane = (r, j) => scalar(registers + 3 * r + j);
  const address = offset => {
    get(0);
    emit(0x28, 2, offset); // i32.load a pointer from the current Fields entry
  };
  const split = record && up.includes('flags');
  const position = split ? 'position' : 'p';
  const velocity = split ? 'velocity' : 'v';
  // Return the byte displacement for an f32 lane, leaving its base
  // address on the Wasm stack. Packed rows need no pointer indirection.
  const vectorAddress = (key, j) => {
    if (record) {
      get(0);
      return (key === position ? record.position : record.velocity) + j * 4;
    }
    address(key === position ? 0 : 4);
    return j * 4;
  };
  const f32 = new DataView(new ArrayBuffer(4));
  const types = [];
  let i = 0;
  function take(op) {
    const insn = code[i++];
    requireOp(insn?.op === op, insn);
    return insn;
  }

  // Fold the zero output count and specialize a single [0, count) loop.
  const dst = split ? null : take('LOADN');
  const start = take('LOADN');
  const limit = take('GETUPVAL');
  const step = take('LOADN');
  const prep = take('FORNPREP');
  const end = prep.pc + prep.d;
  requireOp((split || (dst.d === 0 && dst.a < prep.a)) && start.d === 0 && start.a === prep.a + 2 &&
    limit.a === prep.a && up[limit.b] === count && count > 0 && step.a === prep.a + 1 &&
    step.d === 1, prep);
  emit(...integer(count));
  set(remaining);
  emit(0x03, 0x40, 0x02, 0x40); // loop, block for continue branches

  let stores = 0;
  while (i < code.length && code[i].pc < end) {
    const insn = code[i++];
    const { op, pc, a, b, c, d, aux } = insn;
    const guard = ok => requireOp(ok, insn);
    const bind = (reg, type) => {
      guard(reg > start.a && reg < registers);
      types[reg] = type;
    };
    switch (op) {
      case 'GETUPVAL':
        guard(up[b] === 'entities' || (split && up[b] === 'flags'));
        bind(a, up[b] === 'flags' ? 'flags' : 'array');
        break;
      case 'GETTABLE':
        guard((types[b] === 'array' || types[b] === 'flags') && c === start.a);
        bind(a, types[b] === 'flags' ? 'flagRow' : 'row');
        break;
      case 'GETTABLEKS': {
        const key = k[aux];
        if (key === 'live' || key === 'mask') {
          guard(types[b] === (split ? 'flagRow' : 'row'));
          if (record) {
            get(1);
            emit(0x2d, 0, key === 'live' ? 0 : 1); // i32.load8_u
          } else {
            address(key === 'live' ? 16 : 20);
            if (key === 'live') emit(0x28, 2, 0);
            else emit(0x2b, 3, 0, 0xab); // f64.load, i32.trunc_f64_u
          }
          set(scalar(a));
          bind(a, key === 'live' ? 'bool' : 'uint');
        } else {
          guard(types[b] === 'row' && (key === position || key === velocity));
          for (let j = 0; j < 3; ++j) {
            const offset = vectorAddress(key, j);
            emit(0x2a, 2, ...leb(offset));
            set(lane(a, j));
          }
          bind(a, 'vec');
        }
        break;
      }
      case 'JUMPIFNOT':
        guard(types[a] === 'bool' && pc + 1 + d === end);
        get(scalar(a));
        emit(0x45, 0x0d, 0); // br_if !live
        break;
      case 'FASTCALL2K': {
        // The sandboxed builtin can take its fast path for uint8 masks.
        guard(a === band && types[b] === 'uint' && Number.isInteger(k[aux]) &&
          k[aux] >= 0 && k[aux] <= 255);
        const load = take('LOADK');
        const imp = take('GETIMPORT');
        const call = take('CALL');
        guard(call.pc === pc + c + 1 && call.b === 3 && call.c === 2 &&
          imp.a === call.a && b === call.a + 1 && load.a === call.a + 2 && load.d === aux);
        get(scalar(b));
        emit(...integer(k[aux]), 0x71);
        set(scalar(call.a));
        bind(call.a, 'uint');
        types.length = call.a + 1;
        break;
      }
      case 'JUMPXEQKN': {
        const n = k[aux & 0xffffff];
        guard(types[a] === 'uint' && Number.isInteger(n) && n >= 0 && n <= 255 &&
          pc + 1 + d === end);
        get(scalar(a));
        emit(...integer(n), aux >>> 31 ? 0x47 : 0x46, 0x0d, 0);
        break;
      }
      case 'MULK':
      case 'ADD':
      case 'SUB':
        guard(types[b] === 'vec' && (op === 'MULK' ? Number.isFinite(k[c]) : types[c] === 'vec'));
        for (let j = 0; j < 3; ++j) {
          get(lane(b, j));
          if (op === 'MULK') {
            f32.setFloat32(0, k[c], true);
            emit(0x43, ...new Uint8Array(f32.buffer), 0x94);
          } else {
            get(lane(c, j));
            emit(op === 'ADD' ? 0x92 : 0x93);
          }
          set(lane(a, j));
        }
        bind(a, 'vec');
        break;
      case 'SETTABLEKS':
        guard(types[b] === 'row' && types[a] === 'vec' && k[aux] === position);
        for (let j = 0; j < 3; ++j) {
          const offset = vectorAddress(position, j);
          get(lane(a, j));
          emit(0x38, 2, ...leb(offset));
        }
        ++stores;
        break;
      default:
        guard(false);
    }
  }

  const loop = take('FORNLOOP');
  requireOp(loop.pc === end && loop.a === prep.a && loop.pc + loop.d === prep.pc && stores === 1, loop);
  emit(0x0b); // end continue block
  get(0);
  emit(...integer(record ? record.stride : 24), 0x6a);
  set(0);
  if (record) {
    get(1);
    emit(...integer(2), 0x6a); // next live/mask pair
    set(1);
  }
  get(remaining);
  emit(...integer(1), 0x6b, 0x22, remaining, 0x0d, 0, 0x0b); // br_if --remaining
  const result = take(split ? 'LOADN' : 'DIVK');
  requireOp(split ? result.d === 0 : result.b === dst.a && k[result.c] > 0, result);
  const ret = take('RETURN');
  requireOp(ret.a === result.a && ret.b === 2 && i === code.length, ret);
  emit(...integer(0));
  return moduleBytes(out, registers, record);
}
