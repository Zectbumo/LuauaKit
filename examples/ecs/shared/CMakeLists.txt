cmake_minimum_required(VERSION 3.28)
project(shared_ecs LANGUAGES C CXX)
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure this example with emcmake")
endif()

set(LUAU_BUILD_TESTS OFF CACHE BOOL "")
set(LUAU_BUILD_CLI OFF CACHE BOOL "")
include(../../../cmake/Luaua.cmake)
option(ECS_LOGIC_ONLY "Build the direct WebGPU game logic comparison without SDL" OFF)
set(ECS_LUAUA_LOCAL_SOURCE "" CACHE PATH "Optional local checkout of Luaua feature/packed-records")
add_luaua(feature/packed-records "${ECS_LUAUA_LOCAL_SOURCE}")

if(ECS_LOGIC_ONLY)
  # lua_pcall must catch errors from the record constructor and setters.
  target_compile_options(Luau.VM PRIVATE -fexceptions)
  add_executable(logic logic.cpp packed.h)
  target_compile_options(logic PRIVATE -fexceptions)
  target_link_libraries(logic PRIVATE Luau.Compiler Luau.VM Luau.VM.Internals)
  target_compile_features(logic PRIVATE cxx_std_17)
  target_link_options(logic PRIVATE
    -O3 -fexceptions --no-entry -sIMPORTED_MEMORY
    -sINITIAL_MEMORY=67108864 -sALLOW_MEMORY_GROWTH=0
    -sEXPORT_ES6 -sMODULARIZE -sENVIRONMENT=web -sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString
    -sINCOMING_MODULE_JS_API=wasmMemory)
  set_target_properties(logic PROPERTIES SUFFIX ".js")
  return()
endif()

set(SDL_WEBGPU ON CACHE BOOL "")
set(SDL_SHARED OFF CACHE BOOL "")
set(SDL_STATIC ON CACHE BOOL "")
option(ECS_SDL_PATCHED "Build both experimental SDL WebGPU patches" OFF)
option(ECS_SDL_VIEW_ONLY "Build only the SDL swapchain view experiment" OFF)
set(ECS_SDL_LOCAL_SOURCE "" CACHE PATH "SDL working tree for the local benchmark")
if((ECS_SDL_PATCHED AND ECS_SDL_VIEW_ONLY) OR
   (ECS_SDL_LOCAL_SOURCE AND (ECS_SDL_PATCHED OR ECS_SDL_VIEW_ONLY)))
  message(FATAL_ERROR "Select only one SDL experiment per build directory")
endif()
set(sdl_source sdl)
set(variant web)
if(ECS_SDL_LOCAL_SOURCE)
  if(NOT EXISTS "${ECS_SDL_LOCAL_SOURCE}/CMakeLists.txt" OR
     NOT EXISTS "${ECS_SDL_LOCAL_SOURCE}/src/gpu/webgpu/SDL_gpu_webgpu.c")
    message(FATAL_ERROR "ECS_SDL_LOCAL_SOURCE must point to the root of an SDL checkout with the WebGPU backend")
  endif()
  set(variant local)
elseif(ECS_SDL_PATCHED OR ECS_SDL_VIEW_ONLY)
  set(variant view)
  find_package(Git REQUIRED)
  set(patches "${CMAKE_CURRENT_SOURCE_DIR}/0001-surface-view.patch")
  if(ECS_SDL_PATCHED)
    set(variant patched)
    list(APPEND patches "${CMAKE_CURRENT_SOURCE_DIR}/0002-queue-retirement.patch")
  endif()
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${patches})
  # FetchContent does not reapply edited patches to a populated source tree.
  # Give each patch series its own clean extraction.
  set(series "")
  foreach(patch IN LISTS patches)
    file(SHA256 "${patch}" hash)
    string(APPEND series "${hash}")
  endforeach()
  string(SHA256 series "${series}")
  string(SUBSTRING "${series}" 0 12 revision)
  set(sdl_source sdl_${revision})
  set(apply_patches PATCH_COMMAND ${CMAKE_COMMAND} -E env
    "GIT_CEILING_DIRECTORIES=${FETCHCONTENT_BASE_DIR}"
    "${GIT_EXECUTABLE}" apply --whitespace=error ${patches})
endif()
if(ECS_SDL_LOCAL_SOURCE)
  # Build the working tree directly, including edits that have not been committed.
  add_subdirectory("${ECS_SDL_LOCAL_SOURCE}" _deps/sdl-local-build EXCLUDE_FROM_ALL)
else()
  FetchContent_Declare(${sdl_source}
    URL https://codeload.github.com/libsdl-org/SDL/tar.gz/5bd067cf1f16f27db721d142d2fbb6fbcde85c78
    URL_HASH SHA256=83061E9A949696FAA3B81471A5D63020183BD08505350EA83B16A397876A1CE6
    EXCLUDE_FROM_ALL ${apply_patches})
  FetchContent_MakeAvailable(${sdl_source})
endif()

# Identify the backend compiled into the Wasm file without exposing local paths.
get_target_property(sdl_root SDL3-static SOURCE_DIR)
set(backend "${sdl_root}/src/gpu/webgpu/SDL_gpu_webgpu.c")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${backend}")
file(SHA256 "${backend}" backend_hash)
string(SUBSTRING "${backend_hash}" 0 12 backend_id)
add_executable(runtime runtime.cpp)
target_compile_definitions(runtime PRIVATE ECS_SDL_BUILD="${variant}:${backend_id}")
target_link_libraries(runtime PRIVATE SDL3::SDL3-static Luau.Compiler Luau.VM)
target_compile_features(runtime PRIVATE cxx_std_17)
# Observe the pinned SDL backend at WebGPU boundaries without editing SDL.
target_compile_options(runtime PRIVATE --use-port=emdawnwebgpu)
target_link_options(runtime PRIVATE
  -Wl,--wrap=wgpuInstanceWaitAny
  -Wl,--wrap=wgpuSurfaceGetCurrentTexture
  -Wl,--wrap=wgpuRenderPassEncoderDraw
  -Wl,--wrap=wgpuQueueSubmit
  -Wl,--wrap=wgpuQueueOnSubmittedWorkDone
  -O3 -fexceptions --no-entry -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536
  -sIMPORTED_MEMORY -sINITIAL_MEMORY=67108864 -sALLOW_MEMORY_GROWTH=0
  -sEXPORT_ES6 -sMODULARIZE -sENVIRONMENT=web -sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString
  -sINCOMING_MODULE_JS_API=wasmMemory,canvas,printErr)
set_target_properties(runtime PROPERTIES SUFFIX ".js")
