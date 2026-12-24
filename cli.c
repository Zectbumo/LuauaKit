/* Copy an optional schema into the generator's bounded input region.
 * Parsing, layout, diagnostics and output generation all run in WAT. */
#include <stdio.h>
#include <string.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#include "host.h"
#include "buffers.h"

static int generate(w2c_layout *module, u32 mode, const char *path) {
  if (w2c_layout_check_padding(module) != 32) return 1;
  if (!path) return write_result(module, "Entity", w2c_layout_generate(module, mode));

  u32 n;
  if (read_source(w2c_layout_memory(module), w2c_layout_input_ptr(module),
      w2c_layout_input_capacity(module), path, &n)) return 1;
  return write_result(module, path, w2c_layout_generate_schema(module, mode, n));
}

int main(int argc, char **argv) {
#ifdef _WIN32
  /* Preserve the generator's LF bytes when stdout is redirected. */
  if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 1;
#endif
  const char *modes[] = { "wat", "js", "wgsl", "stores", "state", "luaua" };
  const unsigned count = sizeof modes / sizeof modes[0];
  unsigned mode = 0;
  while (argc >= 2 && mode < count && strcmp(modes[mode], argv[1])) ++mode;
  if (argc < 2 || argc > 3 || mode == count) {
    fputs("usage: emit wat|js|wgsl|stores|state|luaua [schema-file|-]\n", stderr);
    return 2;
  }
  wasm_rt_init();
  w2c_layout module;
  wasm2c_layout_instantiate(&module);
  int status = generate(&module, mode, argc == 3 ? argv[2] : NULL);
  wasm2c_layout_free(&module);
  wasm_rt_free();
  return status;
}
