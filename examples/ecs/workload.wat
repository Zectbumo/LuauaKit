;; The demo uses the high 16 bits of an LCG, scaled to [0,1).
(global $state (mut i32) (i32.const 0))
(func $sample (result f32)
  (global.set $state
    (i32.add (i32.mul (global.get $state) (i32.const 1664525)) (i32.const 1013904223)))
  (f32.mul (f32.convert_i32_u (i32.shr_u (global.get $state) (i32.const 16)))
           (f32.const 0x1p-16)))

;; Only a fresh instance can be seeded. Never resurrect outstanding handles.
(func $populate (export "populate") (param $seed i32) (result i32) (local $id i32)
  (if (global.get $used) (then (return (i32.const 0))))
  (global.set $state (local.get $seed))
  (loop $spawn
    (local.set $id (call $create))
    (drop (call $set_position (local.get $id) (call $sample) (call $sample) (call $sample)))
    (drop (call $set_velocity (local.get $id)
      (f32.mul (f32.add (call $sample) (f32.const 1)) (f32.const 0.0625))
      (f32.mul (f32.sub (call $sample) (f32.const 0.5)) (f32.const 0.03125))
      (f32.mul (f32.sub (call $sample) (f32.const 0.5)) (f32.const 0.03125))))
    (drop (call $set_health (local.get $id) (f32.mul (call $sample) (f32.const 100))))
    (br_if $spawn (i32.lt_u (global.get $used) (i32.const 10000))))
  (global.get $used))
