# Use the same Luaua 0.751 pair for the browser and standalone benchmarks.
# Pin the published commits so both builds can be reproduced after a branch moves.
include(FetchContent)

function(add_luaua variant local_source)
  if(variant STREQUAL "main")
    set(revision 8a22f03393b1d65f1b0653af0aa83973cb572e62)
    set(hash b4694cb2520b913800df661de1bb1d6b91c0ebd8361e278a5e738c607b0fa4bd)
  elseif(variant STREQUAL "feature/packed-records")
    set(revision 281fa07148d96a8cccb441e034ad1b4d4f86c72f)
    set(hash 458a1a87eeef2c4e7f5698ca3cdd0f3ed8c0124056e62b93ed35deba9fd1184b)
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
