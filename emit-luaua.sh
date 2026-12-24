#!/bin/sh
# Luaua's Windows CLI writes CRLF even to a pipe. Capture its exit status
# before filtering, so a rejected layout never becomes a successful build.
set -eu
output=$("${LUAUA:-luau}" --fflags=DebugLuauRecords=true emit.luau -a "$@")
printf '%s\n' "$output" | tr -d '\r'
