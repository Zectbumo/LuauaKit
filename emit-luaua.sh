#!/bin/sh
# Luaua's Windows CLI writes CRLF even to a pipe. Capture its exit status
# before filtering, so a rejected layout never becomes a successful build.
set -eu
if [ -z "${LUAUA:-}" ] && [ -x build/watpp/luau ]; then
  LUAUA=build/watpp/luau
fi
output=$("${LUAUA:-luau}" --fflags=DebugLuauRecords=true emit.luau -a "$@")
printf '%s\n' "$output" | tr -d '\r'
