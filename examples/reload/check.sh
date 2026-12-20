# Link each real counter module to one host memory using WABT's script runner.
set -eu
dir=examples/reload
tmp=$dir/check-$$.tmp
mkdir "$tmp"
trap 'rm -f "$tmp"/run.wast "$tmp"/run.json "$tmp"/run.*.wasm; rmdir "$tmp"' 0

counter() {
  echo '(module'
  ./watpp "$dir/state.watm" "$dir/$1.watm" "$dir/counter.watm"
  echo ')'
}

{
  cat <<'WAST'
(module $host
  (memory (export "memory") 1 1)
  (func (export "read") (param i32) (result i32) (i32.load (local.get 0))))
(register "env" $host)
WAST
  counter v1
  echo '(invoke "initialize" (i32.const 0))'
  echo '(assert_return (invoke "step" (i32.const 0) (i32.const 4096)) (i32.const 101))'
  counter v2
  echo '(assert_return (invoke $host "read" (i32.const 4)) (i32.const 101))'
  echo '(assert_return (invoke "step" (i32.const 0) (i32.const 4096)) (i32.const 106))'
  echo '(assert_return (invoke $host "read" (i32.const 4096)) (i32.const 5))'
  counter v1
  echo '(assert_return (invoke "step" (i32.const 0) (i32.const 4096)) (i32.const 107))'
  echo '(assert_return (invoke $host "read" (i32.const 0)) (i32.const 3))'
  echo '(assert_return (invoke $host "read" (i32.const 4096)) (i32.const 1))'
} > "$tmp/run.wast"
wast2json --enable-annotations "$tmp/run.wast" -o "$tmp/run.json"
cmp "$dir/v1.wasm" "$tmp/run.1.wasm"
cmp "$dir/v2.wasm" "$tmp/run.2.wasm"
cmp "$dir/v1.wasm" "$tmp/run.3.wasm"
spectest-interp "$tmp/run.json"
