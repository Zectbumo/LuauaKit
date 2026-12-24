# Run from the project root. Exercise the same CLI that produces the assets.
set -eu
base=examples/layouts/records
out=$base.out.tmp
err=$base.err.tmp
trap 'rm -f "$out" "$err"' 0
for mode in wat js wgsl stores state luaua; do
  ./emit "$mode" - < "$base.schema" > "$out"
  suffix=$mode
  if [ "$mode" = luaua ]; then suffix=luau; fi
  cmp "$out" "$base.$suffix"
done

reject() {
  if ./emit "$1" - > "$out" 2> "$err"; then
    echo "expected rejection $2" >&2
    exit 1
  fi
  test ! -s "$out"
  grep -F -e "$2" "$err" > /dev/null || { cat "$err" >&2; exit 1; }
}

for mode in wat js wgsl stores state luaua; do
  printf 'struct A { id:u32 }\nstruct A { id:i32 }' | reject "$mode" '-:2:8: E8:'
  printf 'struct B {\r\n  id:u32,\r\n  id:f32 }' | reject "$mode" '-:3:3: E11:'
  printf 'struct A { x:bool }' | reject "$mode" '-:1:14: E13:'
done
printf '' | reject wat 'E3:'
printf 'struct A {}' | reject js 'E10:'
printf 'struct A { x:i32 y:i32 }' | reject js 'E14:'
printf 'struct A { x:i32 }\000stuff' | reject js 'E4:'
printf 'struct A { stride:f32 }' | reject js 'E7:'
printf 'struct A { var:i32 }' | reject wgsl 'E7:'
printf 'struct Object { x:i32 }' | reject js 'E7:'
printf 'struct A_B { x:i32 }' | reject wat 'E6:'
printf 'struct A { x%063d:f32 }' 0 | reject wat 'E5:'

# Test exact and overflowing limits, including expansion of compact input.
printf 'struct T {x:i32}%8176s' '' | ./emit js - > "$out"
printf 'struct T {x:i32}%8177s' '' | reject js '-:1:8193: E2:'
records() {
  i=0
  while [ "$i" -lt "$1" ]; do
    printf 'struct R%d {' "$i"
    j=0
    while [ "$j" -lt "$2" ]; do
      printf 'v%d:vec4u,' "$j"
      j=$((j+1))
    done
    printf '}\n'
    i=$((i+1))
  done
}
records 16 1 | ./emit js - > "$out"
records 17 1 | reject js 'E15:'
records 1 64 | ./emit wat - > "$out"
records 1 65 | reject wat 'E15:'
records 4 64 | reject wat 'E16:'
records 1 64 | ./emit luaua - > "$out"
test "$(grep -c '"vec4u"' "$out")" -eq 64
records 1 65 | reject luaua 'E15:'
echo 'Multi-record generation and diagnostic checks passed'
