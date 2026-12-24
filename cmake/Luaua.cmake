# Use the same Luaua 0.751 pair for the browser and standalone benchmarks.
# Pin the published commits so both builds can be reproduced after a branch moves.
include(FetchContent)

function(add_luaua variant local_source)
  if(variant STREQUAL "main")
    set(revision fadd3d52849da12a3c807b7518a3719e7fa30882)
    set(hash 3935b4cf9d8ad573b1ef112ad49f8e01b1163ea309c64f6f4344c091db009cda)
  elseif(variant STREQUAL "feature/packed-records")
    set(revision 251db2d2aa23d2097fae17ce3e958ea1bea52300)
    set(hash ae6ecb774cfd0d74bff46dd3f1abd03a1daf60d96bba4e0a14897610de7f23de)
  else()
    message(FATAL_ERROR "Unknown Luaua variant: ${variant}")
  endif()

  if(local_source)
    if(NOT EXISTS "${local_source}/VM/src/lrecord.cpp")
      message(FATAL_ERROR "The local Luaua checkout must include packed record arrays")
    endif()
    set(FETCHCONTENT_SOURCE_DIR_LUAUA "${local_source}")
  endif()
  FetchContent_Declare(luaua
    URL "https://codeload.github.com/Zectbumo/Luaua/tar.gz/${revision}"
    URL_HASH "SHA256=${hash}"
    EXCLUDE_FROM_ALL)
  FetchContent_MakeAvailable(luaua)
  set(luaua_SOURCE_DIR "${luaua_SOURCE_DIR}" PARENT_SCOPE)
endfunction()
