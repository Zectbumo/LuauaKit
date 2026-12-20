/* Output adapter only. The generator supplies the text and diagnostics. */
#include <stdio.h>
#include "host.h"
#include "buffers.h"

int write_result(w2c_layout *module, const char *source, u32 length) {
  wasm_rt_memory_t *mem = w2c_layout_memory(module);
  if (!length) {
    fprintf(stderr, "%s:%u:%u: E%u: ", source, w2c_layout_error_line(module),
      w2c_layout_error_column(module), w2c_layout_error_code(module));
    write_error(mem, w2c_layout_error_message(module));
    return 1;
  }
  return write_bytes(mem, w2c_layout_output_ptr(module), length);
}
