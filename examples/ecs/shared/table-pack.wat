;; The VM roots the tables and output buffer. Each Fields entry contains
;; six wasm32 pointers to the current Luaua values, valid for this pass.
(import "env" "memory" (memory 1024 1024))

;; Control for the packed JIT. The host checks the Entity layout and owns
;; both arrays. Only the first three float lanes change during simulation.
(func (export "update_records") (param $row i32) (param $flags i32) (param $n i32) (param $dt f32)
  (if (i32.eqz (local.get $n)) (then return))
  (loop $each
    (if (i32.and (i32.load8_u (local.get $flags))
          (i32.eq (i32.and (i32.load8_u offset=1 (local.get $flags)) (i32.const 3)) (i32.const 3)))
      (then
        (call $store_position (local.get $row)
          (f32.add (f32.load (local.get $row))
            (f32.mul (f32.load offset=16 (local.get $row)) (local.get $dt)))
          (f32.add (f32.load offset=4 (local.get $row))
            (f32.mul (f32.load offset=20 (local.get $row)) (local.get $dt)))
          (f32.add (f32.load offset=8 (local.get $row))
            (f32.mul (f32.load offset=24 (local.get $row)) (local.get $dt))))))
    (local.set $row (i32.add (local.get $row) (global.get $entity_stride)))
    (local.set $flags (i32.add (local.get $flags) (i32.const 2)))
    (br_if $each (local.tee $n (i32.sub (local.get $n) (i32.const 1))))))

(func (export "pack") (param $row i32) (param $n i32) (param $dst i32) (param $bytes i32) (result i32)
  (local $i i32) (local $written i32) (local $p i32) (local $v i32) (local $gen i32)
  (if (i32.or (i32.eqz (local.get $row)) (i32.eqz (local.get $dst))) (then unreachable))
  (if (i32.gt_u (local.get $n) (i32.div_u (local.get $bytes) (global.get $entity_stride)))
    (then unreachable))
  (block $done
    (loop $each
      (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
      ;; Only live entities with Position, Velocity and Health are visible.
      (if (i32.and
            (i32.load (i32.load offset=16 (local.get $row)))
            (i32.eq (i32.and (i32.trunc_f64_u (f64.load (i32.load offset=20 (local.get $row))))
                             (i32.const 7)) (i32.const 7)))
        (then
          (local.set $p (i32.load (local.get $row)))
          (local.set $v (i32.load offset=4 (local.get $row)))
          (local.set $gen (i32.trunc_f64_u (f64.load (i32.load offset=12 (local.get $row)))))
          (call $store_position (local.get $dst)
            (f32.load (local.get $p)) (f32.load offset=4 (local.get $p)) (f32.load offset=8 (local.get $p)))
          (call $store_health (local.get $dst)
            (f32.demote_f64 (f64.load (i32.load offset=8 (local.get $row)))))
          (call $store_velocity (local.get $dst)
            (f32.load (local.get $v)) (f32.load offset=4 (local.get $v)) (f32.load offset=8 (local.get $v)))
          (call $store_id (local.get $dst)
            (i32.or (local.get $i) (i32.shl (local.get $gen) (i32.const 16))))
          (local.set $dst (i32.add (local.get $dst) (global.get $entity_stride)))
          (local.set $written (i32.add (local.get $written) (i32.const 1)))))
      (local.set $row (i32.add (local.get $row) (i32.const 24)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $each)))
  (local.get $written))
