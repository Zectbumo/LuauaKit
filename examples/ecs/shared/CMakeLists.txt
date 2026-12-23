cmake_minimum_required(VERSION 3.28)
project(shared_ecs LANGUAGES C CXX)
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure this example with emcmake")
endif()

set(LUAU_BUILD_TESTS OFF CACHE BOOL "")
set(LUAU_BUILD_CLI OFF CACHE BOOL "")
include(../../../cmake/Luaua.cmake)
option(ECS_LOGIC_ONLY "Build the direct WebGPU game logic comparison without SDL" ON)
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
