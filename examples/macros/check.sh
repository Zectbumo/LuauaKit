# End-to-end expansion, assembly, execution and diagnostic mapping.
set -eu
dir=examples/macros
src=$dir/guards.watm
main=$dir/sum.watm
out=$dir/sum.wat.tmp
map=$dir/sum.map.tmp
err=$dir/sum.err.tmp
bin=$dir/sum.wasm.tmp
trap 'rm -f "$out" "$map" "$err" "$bin"' 0

./watpp "$src" "$main" > "$out"
./watpp -m "$src" "$main" > "$map"
# Captured from the original WAT processor before the Luaua port.
cmp "$out" "$dir/expected.wat"
cmp "$map" "$dir/expected.map"
cmp "$out" "$dir/sum.expanded.wat"
cmp "$map" "$dir/sum.map"
./watpp "$src" - < "$main" | cmp - "$out"
test "$(wc -l < "$out")" -eq "$(wc -l < "$map")"
grep -F 'sum @literal \"values\"' "$out" > /dev/null
grep -F '%use not_a_call' "$out" > /dev/null
cp "$dir/sum.wasm" "$bin"

# WABT can point one past the last line for an unclosed form.
printf '(module\n' | ./watpp - > "$out"
printf '(module\n' | ./watpp -m - > "$map"
if sh assemble.sh "$out" "$map" "$bin" 2> "$err"; then exit 1; fi
grep -F -e '-:1: source (last expanded line before EOF)' "$err" > /dev/null

# An invalid instruction must report its definition and both call sites,
# with WABT's caret still pointing into the expanded line.
sed 's/i32.ge_s/i32.bad_op/' "$src" | ./watpp - "$main" > "$out"
sed 's/i32.ge_s/i32.bad_op/' "$src" | ./watpp -m - "$main" > "$map"
if sh assemble.sh "$out" "$map" "$bin" 2> "$err"; then exit 1; fi
for msg in '-:5: source' '-:12: expanded here' "$main:8: expanded here" 'i32.bad_op'; do
  grep -F -e "$msg" "$err" > /dev/null || { cat "$err" >&2; exit 1; }
done
# A failed assembly preserves the last valid binary.
cmp "$dir/sum.wasm" "$bin"

reject() {
  if ./watpp - > "$out" 2> "$err"; then
    echo "expected macro error $1" >&2
    exit 1
  fi
  test ! -s "$out"
  grep -F -e "$1" "$err" > /dev/null || { cat "$err" >&2; exit 1; }
}

printf ';; first\r\n%%macro bad\r\n  @oops\r\n%%end\r\n%%use bad' | reject '-:3:3: M18:'
grep -F -e '-:5: expanded here' "$err" > /dev/null
printf '%%macro a\n%%use b\n%%end\n%%macro b\n%%use a\n%%end\n%%use a\n' | reject 'M23:'
printf '%%macro a x\n@x\n%%end\n%%use a\n' | reject 'M21:'
printf '%%macro a x\n@x\n%%end\n%%use a (broken' | reject 'M22:'
printf '%%macro a x x\n%%end' | reject 'M9:'
printf '%%const a 0\n%%string a "oops"' | reject 'M9:'
printf '%%macro a\nnop' | reject 'M15:'
printf '%%const bad 0xz' | reject 'M10:'
printf '%%string bad name' | reject 'M11:'
printf '%%use missing' | reject 'M20:'
printf '(loop @.outside)' | reject 'M19:'
printf '(loop $__pp1_skip)' | reject 'M6:'
printf '(; never closed' | reject 'M5:'
printf '"unterminated' | reject 'M4:'
printf 'nop\000tail' | reject 'M3:'
printf ';;%65534s' '' | ./watpp - > "$out"
test "$(wc -c < "$out")" -eq 65537
printf ';;%65535s' '' | reject 'M1:'
awk 'BEGIN { print "%macro wide"; printf ";;%4096s\n", ""; print "%end"
  for (i = 0; i < 64; ++i) print "%use wide" }' | reject 'M27:'

./watpp layout.wat | cmp - layout.wat
echo 'Macro expansion, label hygiene and nested source maps passed'
