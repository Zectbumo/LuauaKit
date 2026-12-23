#include "Luau/CodeGen.h"
#include "Luau/Compiler.h"
#include "Luau/Flags.h"
#include "lua.h"
#include "lualib.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <vector>

struct alignas(16) Entity {
  float p[3], health, v[3];
  uint32_t id;
};
static_assert(sizeof(Entity) == 32 && offsetof(Entity, health) == 12 &&
  offsetof(Entity, v) == 16 && offsetof(Entity, id) == 28);

static void require(bool ok, const char* message) {
  if (!ok) {
    fprintf(stderr, "%s\n", message);
    exit(1);
  }
}

static void call(lua_State* L, int args, int results) {
  if (lua_pcall(L, args, results, 0))
    require(false, lua_tostring(L, -1));
}

// Trusted benchmark binding. One dense native allocation and one four-byte
// tagged index per row. The host outlives all views in this VM.
static std::unique_ptr<Entity[]> storage;
static unsigned capacity;

static Entity& item(void* view) {
  return storage[*static_cast<unsigned*>(view)];
}

static int view(lua_State* L) {
  unsigned i = luaL_checkunsigned(L, 1);
  if (i >= capacity) luaL_error(L, "invalid index");
  Entity& e = storage[i];
  memcpy(e.p, luaL_checkvector(L, 2), 12);
  e.health = float(luaL_checknumber(L, 3));
  memcpy(e.v, luaL_checkvector(L, 4), 12);
  e.id = luaL_checkunsigned(L, 5);
  *static_cast<unsigned*>(lua_newuserdatataggedwithmetatable(L, sizeof(unsigned), 1)) = i;
  return 1;
}

static void install(lua_State* L) {
  lua_newtable(L);
  lua_pushcfunction(L, [](lua_State* L) {
    auto& e = item(lua_touserdatatagged(L, 1, 1));
    const char* k = luaL_checkstring(L, 2);
    if (!strcmp(k, "health")) lua_pushnumber(L, e.health);
    else if (!strcmp(k, "id")) lua_pushnumber(L, e.id);
    else {
      auto v = !strcmp(k, "position") ? e.p : e.v;
      lua_pushvector(L, v[0], v[1], v[2]);
    }
    return 1;
  }, "read");
  lua_setfield(L, -2, "__index");
  lua_pushcfunction(L, [](lua_State* L) {
    auto& e = item(lua_touserdatatagged(L, 1, 1));
    const char* k = luaL_checkstring(L, 2);
    if (!strcmp(k, "health")) e.health = float(luaL_checknumber(L, 3));
    else if (!strcmp(k, "position")) memcpy(e.p, luaL_checkvector(L, 3), 12);
    else luaL_error(L, "unexpected field");
    return 0;
  }, "write");
  lua_setfield(L, -2, "__newindex");
  lua_setreadonly(L, -1, true);
  lua_setuserdatametatable(L, 1);
  lua_registeruserdatadirectfieldget(L, 1, "position", [](void* u, void* out) {
    auto v = item(u).p;
    lua_userdatadirectfield_setvector(out, v[0], v[1], v[2]);
  });
  lua_registeruserdatadirectfieldget(L, 1, "velocity", [](void* u, void* out) {
    auto v = item(u).v;
    lua_userdatadirectfield_setvector(out, v[0], v[1], v[2]);
  });
  lua_registeruserdatadirectfieldget(L, 1, "health", [](void* u, void* out) {
    lua_userdatadirectfield_setnumber(out, item(u).health);
  });
  lua_pushcfunction(L, view, "view");
  lua_setglobal(L, "view");
}

static const void* records(lua_State* L, int index, unsigned n) {
  unsigned count, stride, fields;
  auto data = lua_torecordarray(L, index, &count, &stride, &fields);
  require(data && uintptr_t(data)%16 == 0 && count == n && fields == 4 && stride == 32, "bad array");
  const char* names[] = {"position", "health", "velocity", "id"};
  const char* types[] = {"vec3f", "f32", "vec3f", "u32"};
  unsigned offsets[] = {0, 12, 16, 28};
  for (int i = 0; i < 4; ++i) {
    unsigned offset;
    const char* type;
    auto name = lua_recordfield(L, index, i, &type, &offset);
    require(name && !strcmp(name, names[i]) && !strcmp(type, types[i]) && offset == offsets[i], "bad field");
  }
  require(!lua_recordfield(L, index, 4, nullptr, nullptr), "bad ordinal accepted");
  lua_pushnumber(L, 0);
  lua_gettable(L, index);
  require(!lua_torecordarray(L, -1, nullptr, nullptr, nullptr), "row accepted as array");
  lua_pop(L, 1);
  return data;
}

enum Phase { Init, Sequential, Random, Integrate, Conditional, Mixed, Tick, Export, Full, NumPhases };
static const char* phases[] = {"init","sequential","random","integrate","conditional","mixed","tick","export","tick_export"};

static void moveRow(Entity& e) {
  for (int j = 0; j < 3; ++j) e.p[j] += e.v[j]*0.125f;
}

static double cpp(int phase, Entity* a, unsigned n, void* dest) {
  double total = 0;
  switch (phase) {
    case Init:
      for (unsigned i = 0; i < n; ++i) a[i] = {{float(i),2,3},float(i%8),{4,5,6},65536+i};
      break;
    case Sequential:
      for (unsigned i = 0; i < n; ++i) a[i].health += 1;
      break;
    case Random:
      for (unsigned i = 0, k = 0; i < n; ++i) {
        k = (k*21+1)%n;
        a[k].health -= 1;
      }
      break;
    case Integrate:
      for (unsigned i = 0; i < n; ++i) moveRow(a[i]);
      break;
    case Conditional:
      for (unsigned i = 0; i < n; ++i)
        if (a[i].health > 3) a[i].health += 1;
      break;
    case Mixed:
      for (unsigned i = 0; i < n; ++i) total += i%2 ? 7 : a[i].health;
      break;
    case Tick:
    case Full:
      for (unsigned i = 0; i < n; ++i) {
        if (a[i].health > 3) {
          moveRow(a[i]);
          a[i].health -= 0.125f;
        }
      }
      if (phase == Tick) break;
      [[fallthrough]];
    case Export:
      memcpy(dest, a, sizeof(Entity)*n);
      break;
  }
  return total;
}

template<class F>
static double timeUs(int batch, F work) {
  using Clock = std::chrono::steady_clock;
  auto start = Clock::now();
  for (int i = 0; i < batch; ++i) work();
  return std::chrono::duration<double, std::micro>(Clock::now()-start).count()/batch;
}

static void sample(const std::string& source, const std::string& kind, bool native, unsigned n, int round, bool helpers) {
  setLuauFlags(helpers ? "DebugLuauRecordHelpersOnly=true" : "DebugLuauRecordHelpersOnly=false");
  bool host = kind == "cpp", userdata = kind == "userdata";
  size_t bytes = n*sizeof(Entity), live = bytes, peak = bytes;
  double scan = 0, reclaim = 0;
  Luau::CodeGen::CompilationStats stats;
  lua_State* L = nullptr;
  std::vector<Entity> reference(n), output(n);
  void* dest = output.data();
  const void* data = nullptr;
  constexpr int array = 10; // eight functions, destination buffer, then initialized array
  size_t baseline = 0;
  if (!host) {
    L = luaL_newstate();
    if (native) Luau::CodeGen::create(L);
    luaL_openlibs(L);
    if (userdata) install(L);
    luaL_sandbox(L);
    luaL_sandboxthread(L);
    std::string prefix = "local kind = \"" + kind + "\"\n";
    if (kind == "classes")
      prefix += "class Item\n public position\n public health\n public velocity\n public id\nend\n";
    Luau::CompileOptions options;
    options.optimizationLevel = 2;
    options.typeInfoLevel = 1;
    auto bytecode = Luau::compile(prefix + source, options);
    if (luau_load(L, "=workload", bytecode.data(), bytecode.size(), 0))
      require(false, lua_tostring(L, -1));
    if (native) {
      auto result = Luau::CodeGen::compile(L, -1, Luau::CodeGen::CodeGen_ColdFunctions, &stats);
      require(!result.hasErrors() && stats.functionsCompiled >= 8, "incomplete native compilation");
    }
    lua_pushnumber(L, n);
    call(L, 1, 8);
    dest = lua_newbuffer(L, bytes);
    lua_gc(L, LUA_GCCOLLECT, 0);
    lua_gc(L, LUA_GCSTOP, 0);
    baseline = lua_totalbytes(L, -1);
  }

  auto pack = [&] {
    if (data) memcpy(dest, data, bytes);
    else {
      lua_pushvalue(L, Export+1);
      lua_pushvalue(L, array);
      lua_pushvalue(L, array-1);
      call(L, 2, 0);
    }
  };
  std::array<double, NumPhases> timings;
  for (int phase = 0; phase < NumPhases; ++phase) {
    int batch = phase == Init ? 1 : std::max(1, 10000/int(n));
    double sum = 0, expected = 0;
    timings[phase] = timeUs(batch, [&] {
      if (phase == Init && (host || userdata)) {
        capacity = n;
        storage.reset(new Entity[n]);
      }
      if (host) {
        sum += cpp(phase, storage.get(), n, dest);
      } else {
        if (phase != Export) {
          lua_pushvalue(L, (phase == Full ? Tick : phase)+1);
          if (phase != Init) lua_pushvalue(L, array);
          call(L, phase != Init, phase == Init || phase == Mixed);
          if (phase == Mixed) {
            sum += lua_tonumber(L, -1);
            lua_pop(L, 1);
          }
        }
        if (phase == Export || phase == Full) pack();
      }
    });
    if (phase == Init) {
      if (!host) {
        size_t external = userdata ? bytes : 0;
        peak = lua_totalbytes(L, -1) - baseline + external;
        scan = timeUs(1, [&] { lua_gc(L, LUA_GCCOLLECT, 0); });
        live = lua_totalbytes(L, -1) - baseline + external;
        lua_gc(L, LUA_GCRESTART, 0);
      }
      if (host || userdata) data = storage.get();
      if (kind == "records") data = records(L, array, n);
      if (kind == "buffer") data = lua_tobuffer(L, array, nullptr);
    }
    for (int i = 0; i < batch; ++i) if (phase != Export) expected += cpp(phase == Full ? Tick : phase, reference.data(), n, nullptr);
    if (phase < Export) pack();
    require(sum == expected && !memcmp(reference.data(), dest, bytes), phases[phase]);
  }
  if (!host) {
    lua_pop(L, 1);
    reclaim = timeUs(1, [&] { lua_gc(L, LUA_GCCOLLECT, 0); });
    lua_close(L);
  }
  storage.reset();
  if (round < 0) return;
  printf("%s,%s,%u,%d,%zu,%zu,%.4f,%.4f,%zu,%u", host ? "cpp" : helpers ? "helpers" : native ? "native" : "vm",
    kind.c_str(), n, round, live, peak, scan, reclaim, stats.nativeCodeSizeBytes, stats.functionsCompiled);
  for (double t : timings) printf(",%.4f", t);
  puts("");
}

int main() {
  setLuauFlagsDefault();
  setLuauFlags("DebugLuauRecords=true,DebugLuauUserDefinedClasses=true,DebugLuauUserDefinedClassesRuntime=true");
  require(Luau::CodeGen::isSupported(), "requires supported native codegen");
  std::ifstream file("workload.luau");
  std::string source{std::istreambuf_iterator<char>(file), {}};
  require(!source.empty(), "run from the experiment directory");
  printf("mode,kind,n,round,live_bytes,peak_bytes,scan_us,reclaim_us,code_bytes,compiled");
  for (auto p : phases) printf(",%s_us", p);
  puts("");
  const char* paths[] = {"tables","classes","buffer","userdata","records","cpp"};
  for (unsigned n : {1000,10000,100000}) {
    for (int round = -1; round < 12; ++round) {
      for (int i = 0; i < 12; ++i) {
        int path = (i+round+1)%12;
        sample(source, paths[path == 11 ? 4 : path%6], path >= 6, n, round, path == 11);
      }
    }
  }
}
