# Assemble ordered fragments with the usual source map and metadata enabled.
set -eu
out=$1
shift
trap 'rm -f "$out.wat.tmp" "$out.map.tmp"' 0
./watpp "$@" > "$out.wat.tmp"
./watpp -m "$@" > "$out.map.tmp"
sh assemble.sh "$out.wat.tmp" "$out.map.tmp" "$out" --enable-annotations
