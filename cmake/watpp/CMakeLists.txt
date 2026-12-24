cmake_minimum_required(VERSION 3.28)
project(watpp LANGUAGES C CXX)

set(LUAU_BUILD_TESTS OFF CACHE BOOL "")
set(LUAU_BUILD_CLI OFF CACHE BOOL "")
include(../Luaua.cmake)
add_luaua(feature/packed-records "")

# Only trusted processor code goes to the compiler. WAT inputs are data.
set(root "${CMAKE_CURRENT_SOURCE_DIR}/../..")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${root}/macro.luau")
file(READ "${root}/macro.luau" processor)
configure_file(processor.h.in processor.h @ONLY)
add_executable(watpp "${root}/watpp.cpp")
target_include_directories(watpp PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(watpp PRIVATE Luau.Compiler Luau.VM)
target_compile_features(watpp PRIVATE cxx_std_17)
if(EMSCRIPTEN)
  target_compile_options(Luau.VM PRIVATE -fexceptions)
  target_compile_options(watpp PRIVATE -fexceptions)
  target_link_options(watpp PRIVATE -fexceptions --no-entry -sMODULARIZE
    -sEXPORT_ES6 -sENVIRONMENT=web -sALLOW_MEMORY_GROWTH=1 -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32)
  set_target_properties(watpp PROPERTIES OUTPUT_NAME macro SUFFIX ".mjs")
endif()
