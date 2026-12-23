#pragma once

#include <cstdint>
#include <cstddef>
#include <cstring>
#include <lua.h>
#include <lualib.h>

// The array lives for the lifetime of this Wasm instance, just like the VM.
// One tagged Luaua view per row gives the interpreter ordinary field syntax.
namespace packed {
struct alignas(16) Entity {
  float p[3];
  float hp;
  float v[3];
  uint32_t id;
};
struct Flags {
  uint8_t live;
  uint8_t mask;
};
static_assert(sizeof(Entity) == 32 && sizeof(Flags) == 2);
static constexpr int tag = 1;
static Entity *rows;
static Flags *flags;
static unsigned capacity, initialized;

static unsigned indexOf(void *data) {
  return *static_cast<unsigned *>(data);
}

static int create(lua_State *L) {
  unsigned i = luaL_checkunsigned(L, 1);
  if (i != initialized || i >= capacity) luaL_error(L, "Expected next dense record");
  const float *p = luaL_checkvector(L, 2);
  const float *v = luaL_checkvector(L, 3);
  float hp = float(luaL_checknumber(L, 4));
  unsigned gen = luaL_checkunsigned(L, 5);
  unsigned mask = luaL_checkunsigned(L, 7);
  if (gen > 65535 || !lua_toboolean(L, 6) || mask > 255 || (mask & 7) != 7)
    luaL_error(L, "Packed output requires dense, complete entities");
  rows[i] = {{p[0], p[1], p[2]}, hp, {v[0], v[1], v[2]}, (gen << 16) | i};
  flags[i] = {1, uint8_t(mask)};
  auto *view = static_cast<unsigned *>(lua_newuserdatataggedwithmetatable(L, sizeof(unsigned), tag));
  *view = i;
  ++initialized;
  return 1;
}

static unsigned checkView(lua_State *L) {
  void *data = lua_touserdatatagged(L, 1, tag);
  if (!data || indexOf(data) >= initialized) luaL_error(L, "Invalid record");
  return indexOf(data);
}

static int read(lua_State *L) {
  unsigned i = checkView(L);
  const char *name = luaL_checkstring(L, 2);
  const Entity &e = rows[i];
  if (!strcmp(name, "p")) lua_pushvector(L, e.p[0], e.p[1], e.p[2]);
  else if (!strcmp(name, "v")) lua_pushvector(L, e.v[0], e.v[1], e.v[2]);
  else if (!strcmp(name, "hp")) lua_pushnumber(L, e.hp);
  else if (!strcmp(name, "id")) lua_pushnumber(L, e.id);
  else if (!strcmp(name, "generation")) lua_pushnumber(L, e.id >> 16);
  else if (!strcmp(name, "live")) lua_pushboolean(L, flags[i].live);
  else if (!strcmp(name, "mask")) lua_pushnumber(L, flags[i].mask);
  else luaL_error(L, "Unknown record field");
  return 1;
}

static int write(lua_State *L) {
  Entity &e = rows[checkView(L)];
  const char *name = luaL_checkstring(L, 2);
  if (!strcmp(name, "p")) memcpy(e.p, luaL_checkvector(L, 3), sizeof(e.p));
  else if (!strcmp(name, "v")) memcpy(e.v, luaL_checkvector(L, 3), sizeof(e.v));
  else if (!strcmp(name, "hp")) e.hp = float(luaL_checknumber(L, 3));
  else luaL_error(L, "Unknown or read-only record field");
  return 0;
}

static void install(lua_State *L, unsigned count) {
  capacity = count;
  rows = new Entity[count];
  flags = new Flags[count];
  lua_newtable(L);
  lua_pushcfunction(L, read, "Entity.__index");
  lua_setfield(L, -2, "__index");
  lua_pushcfunction(L, write, "Entity.__newindex");
  lua_setfield(L, -2, "__newindex");
  lua_setreadonly(L, -1, true);
  lua_setuserdatametatable(L, tag);
  // The pinned VM supports direct getters for constant field names.
  lua_registeruserdatadirectfieldget(L, tag, "p", [](void *data, void *out) {
    const float *v = rows[indexOf(data)].p;
    lua_userdatadirectfield_setvector(out, v[0], v[1], v[2]);
  });
  lua_registeruserdatadirectfieldget(L, tag, "v", [](void *data, void *out) {
    const float *v = rows[indexOf(data)].v;
    lua_userdatadirectfield_setvector(out, v[0], v[1], v[2]);
  });
  lua_registeruserdatadirectfieldget(L, tag, "live", [](void *data, void *out) {
    lua_userdatadirectfield_setboolean(out, flags[indexOf(data)].live);
  });
  lua_registeruserdatadirectfieldget(L, tag, "mask", [](void *data, void *out) {
    lua_userdatadirectfield_setnumber(out, flags[indexOf(data)].mask);
  });
}

// Confirm the script kept every view in ordinal order before specializing
// array indexing to pointer arithmetic. The table stays frozen afterward.
static bool seal(lua_State *L) {
  if (initialized != capacity) return false;
  for (unsigned i = 0; i < capacity; ++i) {
    lua_rawgeti(L, 1, i);
    void *data = lua_touserdatatagged(L, -1, tag);
    lua_pop(L, 1);
    if (!data || indexOf(data) != i) return false;
  }
  lua_setreadonly(L, 1, true);
  return true;
}
} // namespace packed
