;; A fixed, single-threaded Emscripten heap. The host roots the Luaua buffer
;; containing the nine world pages and checks its extent before instantiation.
(import "env" "memory" (memory 1024 1024))
(import "env" "base" (global $base i32))
(export "memory" (memory 0))
;; Leave the destination outside the heap between calls so accidental bare
;; tick/pack calls cannot write records into the runtime at address zero.
(global $output (mut i32) (i32.const -1))

;; Never retain an SDL mapping after returning. One invocation can emit at
;; most one record per used slot. dt is in the world's reserved padding.
(func $begin_output (param $dst i32) (param $bytes i32)
  (if (i32.or (i32.eqz (local.get $dst))
              (i32.lt_u (local.get $bytes) (i32.mul (global.get $used) (global.get $entity_stride))))
    (then unreachable))
  (global.set $output (local.get $dst)))

(func (export "pack_into") (param $dst i32) (param $bytes i32) (result i32)
  (call $begin_output (local.get $dst) (local.get $bytes))
  (call $pack)
  (global.set $output (i32.const -1)))

(func (export "step") (param $dst i32) (param $bytes i32) (result i32)
  (call $begin_output (local.get $dst) (local.get $bytes))
  (call $tick (f32.load offset=0x88000 (global.get $base)))
  (global.set $output (i32.const -1)))
