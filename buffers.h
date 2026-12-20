#ifndef WAT_TOOLKIT_BUFFERS_H
#define WAT_TOOLKIT_BUFFERS_H

#include <stdio.h>
#include <string.h>
#include "wasm-rt.h"

/* The two build tools share byte transport. Each Wasm module owns its bounds. */
static inline uint8_t *memory_byte(wasm_rt_memory_t *mem, size_t addr) {
#if WABT_BIG_ENDIAN
  addr = mem->size - 1 - addr;
#endif
  return mem->data + addr;
}

static inline int read_source(wasm_rt_memory_t *mem, uint32_t start,
    uint32_t capacity, const char *path, uint32_t *length) {
  if (start > mem->size || capacity > mem->size - start) return 1;
  FILE *in = !strcmp(path, "-") ? stdin : fopen(path, "rb");
  if (!in) {
    perror(path);
    return 1;
  }
  uint32_t n = 0;
  int c;
  while ((c = fgetc(in)) != EOF) {
    /* Report the first excess byte to Wasm without copying it. */
    if (n == capacity) {
      ++n;
      break;
    }
    *memory_byte(mem, start + n++) = (uint8_t)c;
  }
  int failed = ferror(in);
  if (in != stdin && fclose(in) != 0) failed = 1;
  if (failed) {
    fprintf(stderr, "%s: cannot read source\n", path);
    return 1;
  }
  *length = n;
  return 0;
}

static inline int write_bytes(wasm_rt_memory_t *mem, size_t start, uint32_t length) {
  if (start > mem->size || length > mem->size - start) return 1;
  for (uint32_t i = 0; i < length; ++i) {
    if (putchar(*memory_byte(mem, start + i)) == EOF) return 1;
  }
  return fflush(stdout) == 0 ? 0 : 1;
}

static inline void write_error(wasm_rt_memory_t *mem, size_t p) {
  for (; p < mem->size; ++p) {
    uint8_t c = *memory_byte(mem, p);
    if (!c) break;
    fputc(c, stderr);
  }
  fputc('\n', stderr);
}

#endif
