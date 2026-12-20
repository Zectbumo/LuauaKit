# Assemble expanded WAT and annotate WABT diagnostics with the source chain.
# Keep WABT's own column and caret on the expanded line.
set -eu
wat=$1
map=$2
out=$3
shift 3
trap 'rm -f "$out.tmp" "$out.err.tmp"' 0
status=0
wat2wasm "$@" "$wat" -o "$out.tmp" 2> "$out.err.tmp" || status=$?
if test -s "$out.err.tmp"; then
  awk -F '\t' '
    FILENAME == ARGV[1] {
      trace[$1] = $2 ":" $3 ": source"
      for (i = 4; i < NF; i += 2)
        trace[$1] = trace[$1] "\n" $i ":" $(i + 1) ": expanded here"
      next
    }
    {
      if (match($0, /:[0-9]+:[0-9]+: /)) {
        line = substr($0, RSTART + 1, RLENGTH - 1) + 0
        if (line in trace) print trace[line]
        else if ((line - 1) in trace && /EOF/)
          print trace[line - 1] " (last expanded line before EOF)"
      }
      print
    }
  ' "$map" "$out.err.tmp" >&2
fi
test "$status" = 0 || exit "$status"
mv "$out.tmp" "$out"
