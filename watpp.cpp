// Native and browser adapter for the same sandboxed Luaua processor.
#include "processor.h"
#include "Luau/Compiler.h"
#include "lua.h"
#include "lualib.h"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API static
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#endif

// The VM owns the result strings until reset. Locations are a sequence of
// (one-based line, zero-based file) pairs with a zero after each trace.
static lua_State* vm;
static char input[65536 + 1];
static size_t remaining;
static std::vector<uint32_t> traces;
static const char* result;
static size_t length;
static int code, column;

static int number(const char* key) {
  lua_getfield(vm, -1, key);
  int value = lua_tointeger(vm, -1);
  lua_pop(vm, 1);
  return value;
}

static void trace() {
  while (lua_istable(vm, -1)) {
    traces.push_back(number("line"));
    traces.push_back(number("file"));
    lua_getfield(vm, -1, "caller");
    lua_remove(vm, -2);
  }
  lua_pop(vm, 1);
  traces.push_back(0);
}

static int failure() {
  if (!lua_istable(vm, -1)) {
    result = lua_tolstring(vm, -1, &length);
    return code = -1;
  }
  code = number("code");
  column = number("column");
  lua_getfield(vm, -1, "location");
  trace();
  lua_getfield(vm, -1, "message");
  result = lua_tolstring(vm, -1, &length);
  return code;
}

API int reset() {
  static const std::string bytecode = Luau::compile(processor);
  if (vm) lua_close(vm);
  vm = luaL_newstate();
  luaL_openlibs(vm);
  luaL_sandbox(vm);
  luaL_sandboxthread(vm);
  traces.clear();
  remaining = sizeof input - 1;
  code = 0;
  if (luau_load(vm, "=macro.luau", bytecode.data(), bytecode.size(), 0) ||
      lua_pcall(vm, 0, 1, 0) ||
      lua_pcall(vm, 0, 2, 0)) return failure();
  return 0;
}

API int add_source(size_t size) {
  if (size > remaining + 1) size = remaining + 1;
  lua_pushvalue(vm, 1);
  lua_pushlstring(vm, input, size);
  if (lua_pcall(vm, 1, 0, 0)) return failure();
  remaining -= size;
  return 0;
}

API int expand() {
  lua_pushvalue(vm, 2);
  if (lua_pcall(vm, 0, 2, 0)) return failure();
  result = lua_tolstring(vm, -2, &length);
  int count = lua_objlen(vm, -1);
  for (int i = 0; i < count; ++i) {
    lua_rawgeti(vm, -1, i);
    trace();
  }
  return 0;
}

#ifdef __EMSCRIPTEN__
API char* input_ptr() { return input; }
API size_t input_capacity() { return remaining; }
API const char* output_ptr() { return result; }
API size_t output_length() { return length; }
API const uint32_t* locations() { return traces.data(); }
API size_t location_count() { return traces.size(); }
API int error_column() { return column; }
#else
static int process(char** files, bool map) {
  reset();
  for (char** path = files; !code && *path; ++path) {
    if (strpbrk(*path, "\t\r\n")) {
      fputs("watpp: file names cannot contain tabs or newlines\n", stderr);
      return 1;
    }
    FILE* in = !strcmp(*path, "-") ? stdin : fopen(*path, "rb");
    if (!in) {
      perror(*path);
      return 1;
    }
    size_t size = fread(input, 1, remaining + 1, in);
    int failed = ferror(in);
    if (in != stdin && fclose(in)) failed = 1;
    if (failed) {
      fprintf(stderr, "%s: cannot read source\n", *path);
      return 1;
    }
    add_source(size);
  }
  if (!code) expand();
  if (code < 0) {
    fprintf(stderr, "watpp: %s\n", result);
    return 1;
  }
  if (code) {
    fprintf(stderr, "%s:%u:%d: M%d: %s\n", files[traces[1]], traces[0], column, code, result);
    for (size_t i = 2; traces[i]; i += 2)
      fprintf(stderr, "%s:%u: expanded here\n", files[traces[i+1]], traces[i]);
    return 1;
  }
  if (map) {
    unsigned line = 0;
    for (size_t i = 0; i < traces.size(); ++i) {
      if (printf("%u", ++line) < 0) return 1;
      for (; traces[i]; i += 2)
        if (printf("\t%s\t%u", files[traces[i+1]], traces[i]) < 0) return 1;
      if (putchar('\n') == EOF) return 1;
    }
  } else if (fwrite(result, 1, length, stdout) != length) return 1;
  return fflush(stdout) != 0;
}

int main(int argc, char** argv) {
  bool map = argc > 1 && !strcmp(argv[1], "-m");
  if (argc <= 1 + map) {
    fputs("usage: watpp [-m] file|- ...\n", stderr);
    return 2;
  }
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  _setmode(_fileno(stderr), _O_BINARY);
#endif
  int status = process(argv + 1 + map, map);
  lua_close(vm);
  return status;
}
#endif
