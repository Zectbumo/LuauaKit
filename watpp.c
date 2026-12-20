/* A file adapter for macro.wasm. Source IDs are indices in the argument list. */
#include "macro-gen.h"
#include "buffers.h"

static int process(w2c_macro *m, char **files, int map) {
  wasm_rt_memory_t *mem = w2c_macro_memory(m);
  w2c_macro_reset(m);
  for (char **path = files; *path; ++path) {
    if (strpbrk(*path, "\t\r\n")) {
      fputs("watpp: file names cannot contain tabs or newlines\n", stderr);
      return 1;
    }
    u32 n;
    if (read_source(mem, w2c_macro_input_ptr(m), w2c_macro_input_capacity(m), *path, &n))
      return 1;
    w2c_macro_add_source(m, n);
    if (w2c_macro_error_code(m)) break;
  }
  u32 n = w2c_macro_expand(m);
  if (w2c_macro_error_code(m)) {
    u32 loc = w2c_macro_error_location(m);
    fprintf(stderr, "%s:%u:%u: M%u: ", files[w2c_macro_file_index(m, loc)],
      w2c_macro_line_number(m, loc), w2c_macro_error_column(m), w2c_macro_error_code(m));
    write_error(mem, w2c_macro_error_message(m));
    while ((loc = w2c_macro_caller(m, loc))) {
      fprintf(stderr, "%s:%u: expanded here\n",
        files[w2c_macro_file_index(m, loc)], w2c_macro_line_number(m, loc));
    }
    return 1;
  }
  if (!map) return write_bytes(mem, w2c_macro_output_ptr(m), n);

  u32 lines = w2c_macro_line_count(m);
  for (u32 i = 0; i < lines; ++i) {
    if (printf("%u", i + 1) < 0) return 1;
    for (u32 loc = w2c_macro_location(m, i); loc; loc = w2c_macro_caller(m, loc)) {
      if (printf("\t%s\t%u", files[w2c_macro_file_index(m, loc)],
          w2c_macro_line_number(m, loc)) < 0) return 1;
    }
    if (putchar('\n') == EOF) return 1;
  }
  return fflush(stdout) == 0 ? 0 : 1;
}

int main(int argc, char **argv) {
  int map = argc > 1 && !strcmp(argv[1], "-m");
  if (argc <= 1 + map) {
    fputs("usage: watpp [-m] file|- ...\n", stderr);
    return 2;
  }
  wasm_rt_init();
  w2c_macro module;
  wasm2c_macro_instantiate(&module);
  int status = process(&module, argv + 1 + map, map);
  wasm2c_macro_free(&module);
  wasm_rt_free();
  return status;
}
