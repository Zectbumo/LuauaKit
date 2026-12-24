#include <emscripten.h>
#include <lua.h>
#include <lualib.h>
#include <luacode.h>
#include <Luau/Common.h>
#include <Luau/BytecodeUtils.h>
#include <Luau/BytecodeDump.h>
#include <lapi.h>
#include <lstate.h>
#include <ltable.h>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include "packed.h"

#define API extern "C" EMSCRIPTEN_KEEPALIVE

LUAU_FASTFLAG(DebugLuauRecords)
LUAU_FASTFLAG(DebugLuauUserDefinedClasses)
LUAU_FASTFLAG(DebugLuauUserDefinedClassesRuntime)

// Each Wasm instance owns a VM with state, output and phase functions
// rooted at stack indices 1..5 for the duration of a run.
static lua_State *vm;

// table-pack.wat borrows six addresses per entity. Only this adapter knows
// about the pinned Luaua VM layout. No component values are staged here.
struct Fields {
  const float *p, *v;
  const double *hp, *generation;
  const int *live;
  const double *mask;
};
static_assert(sizeof(Fields) == 24 && sizeof(int) == 4);
static_assert(LUA_VECTOR_SIZE == 3 && !LUA_VECTOR_DOUBLE);
static_assert(offsetof(TValue, extra) == offsetof(TValue, value) + 8);
static Fields *fields;
static int slots;
static TString *keys[6];
static int offsets[6];
static LuauClass *entityClass;
enum class Access { Hash, Cached, Class };
static Access accessMode;

// Like GETTABLEKS, cache one slot per field, shared across entities. Test
// the current table's bounds and key before using it, even after a hit.
static inline const TValue *cachedField(LuaTable *t, int field) {
  const int slot = offsets[field];
  TString *key = keys[field];
  if (slot < sizenode(t)) {
    LuaNode *node = gnode(t, slot);
    if (ttisstring(gkey(node)) && tsvalue(gkey(node)) == key)
      return gval(node);
  }
  const TValue *value = luaH_getstr(t, key);
  if (!ttisnil(value)) offsets[field] = gval2slot(t, value);
  return value;
}

// Keep the class rooted at stack index 6. Resolve actual instance offsets
// once, independently of the order in which the compiler stores members.
static bool resolveClass() {
  const TValue *type = luaA_toobject(vm, 6);
  if (!ttisclass(type)) return false;
  entityClass = classvalue(type);
  for (int field = 0; field < 6; ++field) {
    unsigned slot = 0;
    while (slot < entityClass->numberofinstancemembers &&
           entityClass->offsettomember[slot] != keys[field]) ++slot;
    if (slot == entityClass->numberofinstancemembers) return false;
    offsets[field] = int(slot);
  }
  return true;
}

// Only offsets survive across updates. Rebuild the address list from the
// current rows and consume it in WAT before any further VM call.
template<Access mode>
static const Fields *resolveFields() {
  LuaTable *entities = hvalue(luaA_toobject(vm, 1));
  for (int i = 0; i < slots; ++i) {
    const TValue *row = luaH_getnum(entities, i);
    LuaTable *table = nullptr;
    const TValue *members = nullptr;
    if constexpr (mode == Access::Class) {
      if (!ttisobject(row) || objectvalue(row)->lclass != entityClass) return nullptr;
      members = objectvalue(row)->members;
    } else {
      if (!ttistable(row)) return nullptr;
      table = hvalue(row);
    }
    auto get = [table, members](int field) {
      if constexpr (mode == Access::Class)
        return &members[offsets[field]];
      else if constexpr (mode == Access::Cached)
        return cachedField(table, field);
      else
        return luaH_getstr(table, keys[field]);
    };
    const TValue *p = get(0), *v = get(1), *hp = get(2);
    const TValue *gen = get(3), *live = get(4), *mask = get(5);
    if (!ttisvector(p) || !ttisvector(v) || !ttisnumber(hp) ||
        !ttisnumber(gen) || !ttisboolean(live) || !ttisnumber(mask)) return nullptr;
    fields[i] = {vvalue(p), vvalue(v), &nvalue(hp), &nvalue(gen), &bvalue(live), &nvalue(mask)};
  }
  return fields;
}

API const Fields *table_fields() {
  return fields && accessMode == Access::Hash ? resolveFields<Access::Hash>() : nullptr;
}

API const Fields *cached_fields() {
  return fields && accessMode == Access::Cached ? resolveFields<Access::Cached>() : nullptr;
}

API const Fields *class_fields() {
  return fields && accessMode == Access::Class ? resolveFields<Access::Class>() : nullptr;
}

// Keep both arrays rooted on the VM stack through compilation and upload.
static bool matchesField(int array, unsigned slot, const char *name, const char *format, unsigned offset) {
  const char *type;
  unsigned actual;
  const char *key = lua_recordfield(vm, array, slot, &type, &actual);
  return key && !strcmp(key, name) && !strcmp(type, format) && actual == offset;
}

static bool matchesArray(int array, unsigned count, unsigned stride, unsigned fields) {
  unsigned n, size, len;
  return lua_torecordarray(vm, array, &n, &size, &len) && n == count && size == stride && len == fields;
}

// Check the C++ layout against the generated Entity constants at binding.
API const void *record_data(unsigned count, unsigned stride, unsigned align,
    unsigned position, unsigned health, unsigned velocity, unsigned id) {
  if (const void *rows = lua_torecordarray(vm, 1, nullptr, nullptr, nullptr)) {
    if (count != unsigned(slots) || align != 16 || uintptr_t(rows) % align ||
        !matchesArray(1, count, stride, 4) || !matchesArray(2, count, 2, 2) ||
        !matchesField(1, 0, "position", "vec3f", position) || !matchesField(1, 1, "health", "f32", health) ||
        !matchesField(1, 2, "velocity", "vec3f", velocity) || !matchesField(1, 3, "id", "u32", id) ||
        !matchesField(2, 0, "live", "bool", 0) || !matchesField(2, 1, "mask", "u8", 1))
      return nullptr;
    const auto *flags = static_cast<const unsigned char *>(lua_torecordarray(vm, 2, nullptr, nullptr, nullptr));
    for (unsigned i = 0; i < count; ++i)
      if (!flags[2 * i] || (flags[2 * i + 1] & 7) != 7) return nullptr;
    return rows;
  }
  using packed::Entity;
  if (count != packed::capacity || stride != sizeof(Entity) || align != alignof(Entity) ||
      position != offsetof(Entity, p) || health != offsetof(Entity, hp) ||
      velocity != offsetof(Entity, v) || id != offsetof(Entity, id)) return nullptr;
  return packed::rows;
}

API const void *record_flags() {
  if (const void *flags = lua_torecordarray(vm, 2, nullptr, nullptr, nullptr)) return flags;
  return packed::flags;
}

// Describe the loaded update closure once. No VM pointers escape through
// this interface. Each instance runs only the compiled update after binding.
EM_JS(void, begin_update, (int registers, int words, int band), {
  Module['updateProto'] = { registers, words, band, up: [], k: [], code: [] };
});

EM_JS(void, update_value, (int capture, int index, const char *name, double number), {
  const p = Module['updateProto'];
  (capture ? p.up : p.k)[index] = name ? UTF8ToString(name) : number;
});

EM_JS(void, update_op, (int pc, const char *name, unsigned word, unsigned aux), {
  Module['updateProto'].code.push({
    pc, op: UTF8ToString(name), a: word >>> 8 & 255, b: word >>> 16 & 255,
    c: word >>> 24, d: word >> 16, aux: aux >>> 0
  });
});

API bool describe_update() {
  if (slots <= 0) return false;
  const TValue *world = luaA_toobject(vm, 1);
  LuaTable *entities = ttistable(world) ? hvalue(world) : nullptr;
  const TValue *fn = luaA_toobject(vm, 4);
  if (!isLfunction(fn)) return false;
  Closure *closure = clvalue(fn);
  Proto *p = closure->l.p;
  if (!closure->env->safeenv || p->numparams || p->is_vararg || (entities && entities->metatable))
    return false;

  // Specialize only the benchmark's plain, mutable rows. Once this guard
  // passes, the generated code can only replace existing f32 vector lanes.
  if (packed::rows && !entities->readonly) return false;
  if (fields && !table_fields() && !cached_fields() && !class_fields()) return false;
  for (int i = 0; fields && i < slots; ++i) {
    const TValue *row = luaH_getnum(entities, i);
    if (ttistable(row)) {
      if (hvalue(row)->readonly || hvalue(row)->metatable) return false;
    } else if (!ttisobject(row) || objectvalue(row)->lclass->instancemetatable) return false;
    double mask = *fields[i].mask;
    if (!(mask >= 0 && mask <= 255 && int(mask) == mask)) return false;
  }
  begin_update(p->maxstacksize, p->sizecode, LBF_BIT32_BAND);
  for (int i = 0; i < p->nups; ++i) {
    const TValue *v = &closure->l.uprefs[i];
    if (luaO_rawequalObj(world, v)) update_value(1, i, "entities", 0);
    else if (lua_torecordarray(vm, 2, nullptr, nullptr, nullptr) && luaO_rawequalObj(luaA_toobject(vm, 2), v))
      update_value(1, i, "flags", 0);
    else if (ttisnumber(v)) update_value(1, i, nullptr, nvalue(v));
    else return false;
  }
  for (int i = 0; i < p->sizek; ++i) {
    const TValue *v = &p->k[i];
    if (ttisnumber(v)) update_value(0, i, nullptr, nvalue(v));
    for (int j = 0; j < 6; ++j)
      if (ttisstring(v) && tsvalue(v) == keys[j]) update_value(0, i, getstr(keys[j]), 0);
  }
  for (int pc = 0; pc < p->sizecode;) {
    Instruction word = p->code[pc];
    LuauOpcode op = LuauOpcode(LUAU_INSN_OP(word));
    int size = Luau::getOpLength(op);
    if (pc + size > p->sizecode) return false;
    update_op(pc, Luau::Bytecode::getLuauOpcodeName(op), word, size == 2 ? p->code[pc + 1] : 0);
    pc += size;
  }
  return true;
}

EM_JS(int, run_kernel, (int phase, float dt), {
  return Module['runKernel'](phase, dt);
});

static int kernel(lua_State *L) {
  int phase = luaL_checkinteger(L, 1);
  float dt = float(luaL_checknumber(L, 2));
  lua_pushinteger(L, run_kernel(phase, dt));
  return 1;
}

API const char *logic_error() {
  return vm ? lua_tostring(vm, -1) : "Unable to create VM";
}

API bool start_logic(const char *source, const char *kind, int count, unsigned seed) {
  if (vm || count <= 0 || count > 65536) return false;
  const bool records = strcmp(kind, "records") == 0;
  const bool native = strcmp(kind, "native") == 0;
  const bool classes = strcmp(kind, "classesWat") == 0;
  const bool cached = strcmp(kind, "cachedWat") == 0;
  if (classes) {
    FFlag::DebugLuauUserDefinedClasses.value = true;
    FFlag::DebugLuauUserDefinedClassesRuntime.value = true;
  }
  FFlag::DebugLuauRecords.value = native;
  vm = luaL_newstate();
  if (!vm) return false;
  luaL_openlibs(vm);
  luaL_sandbox(vm);
  // Luaua 0.751 declares classes in the script's writable environment.
  luaL_sandboxthread(vm);
  if (records) packed::install(vm, count);
  lua_CompileOptions options = {};
  options.optimizationLevel = 2;
  options.vectorLib = "vector";
  options.vectorCtor = "create";
  size_t size;
  char *code = luau_compile(source, strlen(source), &options, &size);
  int status = luau_load(vm, "logic", code, size, 0);
  free(code);
  if (status) return false;
  lua_pushstring(vm, kind);
  lua_pushinteger(vm, count);
  lua_pushnumber(vm, seed);
  if (strcmp(kind, "hybrid") == 0) lua_pushcfunction(vm, kernel, "kernel");
  else if (records) lua_pushcfunction(vm, packed::create, "Entity");
  else lua_pushnil(vm);
  if (lua_pcall(vm, 4, classes ? 6 : 5, 0)) return false;
  if (native || records || classes || cached || strcmp(kind, "tablesWat") == 0) {
    accessMode = classes ? Access::Class : cached ? Access::Cached : Access::Hash;
    bool valid = lua_istable(vm, 1) && (!records || packed::seal(vm));
    if (native) valid = matchesArray(1, count, 32, 4) && matchesArray(2, count, 2, 2);
    if (!valid) {
      lua_pushstring(vm, "Invalid or reordered entity array");
      return false;
    }
    slots = count;
    if (!records && !native) fields = new Fields[count];
    // Keep the interned keys rooted above the return values.
    const char *names[] = {"p", "v", "hp", "generation", "live", "mask"};
    for (int i = 0; i < 6; ++i) {
      // Native bytecode uses the generated fields plus the two flag keys.
      const char *name = native && i < 4 ? lua_recordfield(vm, 1, i, nullptr, nullptr) : names[i];
      lua_pushstring(vm, name);
      keys[i] = tsvalue(luaA_toobject(vm, -1));
    }
    if (classes && !resolveClass()) {
      lua_pushstring(vm, "Invalid Entity class layout");
      return false;
    }
  }
  lua_gc(vm, LUA_GCCOLLECT, 0);
  return true;
}

API void *logic_buffer(int index, unsigned bytes) {
  size_t size = 0;
  void *ptr = lua_tobuffer(vm, index, &size);
  return size == bytes ? ptr : nullptr;
}

API int run_logic(unsigned phase) {
  if (phase > 2) return -1;
  lua_pushvalue(vm, 3 + phase);
  if (lua_pcall(vm, 0, 1, 0)) return -1;
  int count = lua_tointeger(vm, -1);
  lua_pop(vm, 1);
  return count;
}
