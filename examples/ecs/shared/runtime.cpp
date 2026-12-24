#include <SDL3/SDL.h>
#include <emscripten.h>
#include <webgpu/webgpu.h>
#include <lua.h>
#include <lualib.h>
#include <luacode.h>
#include <cstdlib>
#include <cstring>

#define API extern "C" EMSCRIPTEN_KEEPALIVE

// One independent scripted world per renderer. Both return values stay
// rooted on each VM stack, including across a full collection.
static lua_State *worlds[2];
static constexpr size_t worldBytes = 9 * 65536;
static SDL_Window *window;
static SDL_GPUDevice *gpu;
static SDL_GPUGraphicsPipeline *pipeline;
static SDL_GPUBuffer *storage;
static SDL_GPUTransferBuffer *upload;
static Uint32 bytes;

API const char *sdl_build() {
  return ECS_SDL_BUILD;
}

API const char *last_error() {
  return SDL_GetError();
}

static bool scriptError(lua_State *vm) {
  return SDL_SetError("Luaua: %s", lua_tostring(vm, -1));
}

API void *plain_world() {
  return SDL_calloc(1, worldBytes);
}

API void *start_world(unsigned index, const char *source) {
  if (index >= 2 || worlds[index]) return nullptr;
  lua_State *vm = worlds[index] = luaL_newstate();
  if (!vm) return nullptr;
  luaL_openlibs(vm);
  size_t size = 0;
  char *code = luau_compile(source, strlen(source), nullptr, &size);
  int status = luau_load(vm, "world", code, size, 0);
  free(code);
  if (status || lua_pcall(vm, 0, 2, 0)) {
    scriptError(vm);
    return nullptr;
  }
  lua_gc(vm, LUA_GCCOLLECT, 0);
  void *base = lua_tobuffer(vm, 1, &size);
  if (!base || size != worldBytes || !lua_isfunction(vm, 2)) {
    SDL_SetError("Expected a nine-page Luaua buffer and step function");
    return nullptr;
  }
  return base;
}

API bool script_step(unsigned index) {
  if (index >= 2 || !worlds[index]) return SDL_SetError("Missing Luaua world");
  lua_State *vm = worlds[index];
  lua_pushvalue(vm, 2);
  if (lua_pcall(vm, 0, 0, 0)) return scriptError(vm);
  return true;
}

API void *cpu_output(Uint32 size) {
  bytes = size;
  return SDL_aligned_alloc(16, size);
}

static SDL_GPUShader *shader(const char *code, SDL_GPUShaderStage stage, const char *entry) {
  SDL_GPUShaderCreateInfo info = {};
  info.code = reinterpret_cast<const Uint8 *>(code);
  info.code_size = strlen(code);
  info.entrypoint = entry;
  info.format = SDL_GPU_SHADERFORMAT_WGSL;
  info.stage = stage;
  info.num_storage_buffers = stage == SDL_GPU_SHADERSTAGE_VERTEX ? 1 : 0;
  return SDL_CreateGPUShader(gpu, &info);
}

API bool start_gpu(const char *code, int width, int height, const char *selector) {
  if (!SDL_SetHint(SDL_HINT_EMSCRIPTEN_CANVAS_SELECTOR, selector)) return false;
  if (!SDL_Init(SDL_INIT_VIDEO)) return false;
  window = SDL_CreateWindow(emscripten_get_window_title(), width, height, 0);
  if (!window) return false;
  gpu = SDL_CreateGPUDevice(SDL_GPU_SHADERFORMAT_WGSL, false, "webgpu");
  if (!gpu || !SDL_ClaimWindowForGPUDevice(gpu, window)) return false;

  SDL_GPUBufferCreateInfo buf = {};
  buf.usage = SDL_GPU_BUFFERUSAGE_GRAPHICS_STORAGE_READ;
  buf.size = bytes;
  storage = SDL_CreateGPUBuffer(gpu, &buf);
  if (!storage) return false;
  SDL_GPUTransferBufferCreateInfo transfer = {};
  transfer.usage = SDL_GPU_TRANSFERBUFFERUSAGE_UPLOAD;
  transfer.size = bytes;
  upload = SDL_CreateGPUTransferBuffer(gpu, &transfer);
  if (!upload) return false;

  SDL_GPUColorTargetDescription target = {};
  target.format = SDL_GetGPUSwapchainTextureFormat(gpu, window);
  auto &blend = target.blend_state;
  blend.enable_blend = true;
  blend.src_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  blend.dst_color_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  blend.color_blend_op = SDL_GPU_BLENDOP_ADD;
  blend.src_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ONE;
  blend.dst_alpha_blendfactor = SDL_GPU_BLENDFACTOR_ZERO;
  blend.alpha_blend_op = SDL_GPU_BLENDOP_ADD;

  SDL_GPUGraphicsPipelineCreateInfo info = {};
  info.vertex_shader = shader(code, SDL_GPU_SHADERSTAGE_VERTEX, "particle");
  info.fragment_shader = shader(code, SDL_GPU_SHADERSTAGE_FRAGMENT, "color");
  if (!info.vertex_shader || !info.fragment_shader) return false;
  info.primitive_type = SDL_GPU_PRIMITIVETYPE_TRIANGLELIST;
  info.target_info.color_target_descriptions = &target;
  info.target_info.num_color_targets = 1;
  pipeline = SDL_CreateGPUGraphicsPipeline(gpu, &info);
  SDL_ReleaseGPUShader(gpu, info.vertex_shader);
  SDL_ReleaseGPUShader(gpu, info.fragment_shader);
  return pipeline != nullptr;
}

API const char *adapter_name() {
  return SDL_GetStringProperty(SDL_GetGPUDeviceProperties(gpu), SDL_PROP_GPU_DEVICE_NAME_STRING, "");
}

API void *map_output() {
  return SDL_MapGPUTransferBuffer(gpu, upload, true);
}

API void unmap_output() {
  SDL_UnmapGPUTransferBuffer(gpu, upload);
}

// Resolve two raw WebGPU timestamps per pass, then copy that pair into a
// distinct slot. Read back the whole series once, outside submission timing.
static SDL_GPUBuffer *queries;
static SDL_GPUTransferBuffer *results;
static int slots;

API int start_timer(int samples) {
  if (!SDL_GetGPUTimestampFrequency(gpu)) return 0;
  SDL_GPUBufferCreateInfo buffer = {};
  buffer.usage = SDL_GPU_BUFFERUSAGE_QUERY;
  buffer.size = 16;
  queries = SDL_CreateGPUBuffer(gpu, &buffer);
  if (!queries) return -1;
  SDL_GPUTransferBufferCreateInfo transfer = {};
  transfer.usage = SDL_GPU_TRANSFERBUFFERUSAGE_DOWNLOAD;
  transfer.size = 16 * samples;
  results = SDL_CreateGPUTransferBuffer(gpu, &transfer);
  if (!results) return -1;
  slots = samples;
  return 1;
}

API void *map_times() {
  if (!SDL_WaitForGPUIdle(gpu)) return nullptr;
  return SDL_MapGPUTransferBuffer(gpu, results, false);
}

API void unmap_times() {
  SDL_UnmapGPUTransferBuffer(gpu, results);
}

// One in-flight JS call at a time. The host reads these marks after ccall
// returns, including any Asyncify suspension in swapchain acquisition.
// emscripten_get_now uses the same millisecond clock as performance.now().
static double marks[15];
static bool profiling;

// Split SDL's combined calls at the WebGPU boundary. All wrappers forward
// exactly once. A timestamp after queue registration measures the cost of
// requesting a completion notification, not the time until GPU completion.
extern "C" {
  decltype(wgpuInstanceWaitAny) __real_wgpuInstanceWaitAny;
  decltype(wgpuSurfaceGetCurrentTexture) __real_wgpuSurfaceGetCurrentTexture;
  decltype(wgpuRenderPassEncoderDraw) __real_wgpuRenderPassEncoderDraw;
  decltype(wgpuQueueSubmit) __real_wgpuQueueSubmit;
  decltype(wgpuQueueOnSubmittedWorkDone) __real_wgpuQueueOnSubmittedWorkDone;

  WGPUWaitStatus __wrap_wgpuInstanceWaitAny(WGPUInstance instance, size_t n,
      WGPUFutureWaitInfo *futures, uint64_t timeout) {
    double start = profiling ? emscripten_get_now() : 0;
    auto result = __real_wgpuInstanceWaitAny(instance, n, futures, timeout);
    if (profiling) marks[14] += emscripten_get_now() - start;
    return result;
  }

  void __wrap_wgpuSurfaceGetCurrentTexture(WGPUSurface surface, WGPUSurfaceTexture *target) {
    if (profiling) marks[10] = emscripten_get_now();
    __real_wgpuSurfaceGetCurrentTexture(surface, target);
  }

  void __wrap_wgpuRenderPassEncoderDraw(WGPURenderPassEncoder pass, uint32_t vertices,
      uint32_t instances, uint32_t vertex, uint32_t instance) {
    if (profiling) marks[11] = emscripten_get_now();
    __real_wgpuRenderPassEncoderDraw(pass, vertices, instances, vertex, instance);
  }

  void __wrap_wgpuQueueSubmit(WGPUQueue queue, size_t n, const WGPUCommandBuffer *cmds) {
    __real_wgpuQueueSubmit(queue, n, cmds);
    if (profiling) marks[12] = emscripten_get_now();
  }

  WGPUFuture __wrap_wgpuQueueOnSubmittedWorkDone(WGPUQueue queue,
      WGPUQueueWorkDoneCallbackInfo callback) {
    auto future = __real_wgpuQueueOnSubmittedWorkDone(queue, callback);
    if (profiling) marks[13] = emscripten_get_now();
    return future;
  }
}

// Outside the timed region, submit several buffers before yielding to the
// browser. Exercise both explicit fences and SDL's own retirement queue.
API bool check_fences() {
  SDL_GPUFence *fences[3] = {};
  bool ok = true;
  for (auto &fence : fences) {
    SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(gpu);
    if (!cmd || !(fence = SDL_SubmitGPUCommandBufferAndAcquireFence(cmd))) {
      ok = false;
      break;
    }
  }
  if (ok) ok = SDL_WaitForGPUFences(gpu, false, fences, 3);
  if (ok) ok = SDL_WaitForGPUFences(gpu, true, fences, 3);
  for (auto *fence : fences) {
    if (!fence) continue;
    if (ok && !SDL_QueryGPUFence(gpu, fence)) ok = SDL_SetError("Fence pending after wait");
    SDL_ReleaseGPUFence(gpu, fence);
  }
  return ok && SDL_WaitForGPUIdle(gpu);
}

// Exercise the optional dimensions returned by acquisition after a resize.
// The next ordinary draw verifies that restoring the old size also works.
API bool check_resize() {
  int w, h;
  if (!SDL_GetWindowSize(window, &w, &h) ||
      !SDL_SetWindowSize(window, w / 2, h / 2)) return false;
  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(gpu);
  if (!cmd) return false;
  Uint32 width, height;
  SDL_GPUColorTargetInfo target = {};
  if (!SDL_WaitAndAcquireGPUSwapchainTexture(cmd, window, &target.texture, &width, &height) ||
      !target.texture) {
    SDL_CancelGPUCommandBuffer(cmd);
    return SDL_SetError("No texture after resize");
  }
  target.load_op = SDL_GPU_LOADOP_CLEAR;
  target.store_op = SDL_GPU_STOREOP_STORE;
  SDL_EndGPURenderPass(SDL_BeginGPURenderPass(cmd, &target, 1, nullptr));
  if (!SDL_SubmitGPUCommandBuffer(cmd) || !SDL_WaitForGPUIdle(gpu) ||
      !SDL_SetWindowSize(window, w, h)) return false;
  if (width != Uint32(w / 2) || height != Uint32(h / 2))
    return SDL_SetError("Stale swapchain dimensions");
  return true;
}

API double *profile_marks() {
  return marks;
}

API bool submit(Uint32 count, int sample, bool trace) {
  if (trace) {
    marks[0] = emscripten_get_now();
    marks[14] = 0;
  }
  if (sample >= slots) return SDL_SetError("Invalid timestamp slot");
  SDL_GPUCommandBuffer *cmd = SDL_AcquireGPUCommandBuffer(gpu);
  if (!cmd) return false;
  if (trace) marks[1] = emscripten_get_now();
  SDL_GPUColorTargetInfo target = {};
  profiling = trace;
  bool acquired = SDL_WaitAndAcquireGPUSwapchainTexture(cmd, window, &target.texture, nullptr, nullptr);
  profiling = false;
  if (!acquired || !target.texture) {
    SDL_CancelGPUCommandBuffer(cmd);
    return SDL_SetError("Swapchain texture unavailable");
  }
  if (trace) marks[2] = emscripten_get_now();
  SDL_GPUTransferBufferLocation from = {upload, 0};
  SDL_GPUBufferRegion to = {storage, 0, bytes};
  SDL_GPUCopyPass *copy = SDL_BeginGPUCopyPass(cmd);
  SDL_UploadToGPUBuffer(copy, &from, &to, true);
  SDL_EndGPUCopyPass(copy);
  if (trace) marks[3] = emscripten_get_now();

  target.load_op = SDL_GPU_LOADOP_CLEAR;
  target.store_op = SDL_GPU_STOREOP_STORE;
  target.clear_color = {0.035f, 0.095f, 0.12f, 1.0f};
  SDL_GPUTimestampInfo stamps = {queries, 0, 8};
  SDL_GPURenderPassInfo info = {};
  info.color_target_infos = &target;
  info.num_color_targets = 1;
  if (sample >= 0) info.timestamp_info = &stamps;
  SDL_GPURenderPass *pass = SDL_BeginGPURenderPass2(cmd, &info);
  if (trace) marks[4] = emscripten_get_now();
  SDL_BindGPUGraphicsPipeline(pass, pipeline);
  SDL_BindGPUVertexStorageBuffers(pass, 0, &storage, 1);
  if (trace) marks[5] = emscripten_get_now();
  profiling = trace;
  SDL_DrawGPUPrimitives(pass, 6, count, 0, 0);
  profiling = false;
  if (trace) marks[6] = emscripten_get_now();
  SDL_EndGPURenderPass(pass);
  if (trace) marks[7] = emscripten_get_now();
  if (sample >= 0) {
    SDL_GPUBufferRegion pair = {queries, 0, 16};
    SDL_GPUTransferBufferLocation slot = {results, Uint32(sample) * 16};
    copy = SDL_BeginGPUCopyPass(cmd);
    SDL_DownloadFromGPUBuffer(copy, &pair, &slot);
    SDL_EndGPUCopyPass(copy);
  }
  profiling = trace;
  const bool ok = SDL_SubmitGPUCommandBuffer(cmd);
  profiling = false;
  if (trace) marks[8] = emscripten_get_now();
  return ok;
}
