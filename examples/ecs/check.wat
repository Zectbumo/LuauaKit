;; Only linked into check.wasm. Fail during instantiation so wasm-interp
;; returns a failure status even on builds that merely print export traps.
(start $check)
(func $eq (param $got i32) (param $expected i32)
  (if (i32.ne (local.get $got) (local.get $expected)) (then unreachable)))

(func $complete (param $id i32)
  (call $eq (call $set_position (local.get $id) (f32.const 1) (f32.const 2) (f32.const 3)) (i32.const 1))
  (call $eq (call $set_velocity (local.get $id) (f32.const 2) (f32.const -4) (f32.const 1)) (i32.const 1))
  (call $eq (call $set_health (local.get $id) (f32.const 50)) (i32.const 1)))

(func $reject (param $id i32)
  (call $eq (call $has (local.get $id) (i32.const 1)) (i32.const 0))
  (call $eq (call $remove (local.get $id) (i32.const 1)) (i32.const 0))
  (call $eq (call $set_position (local.get $id) (f32.const 0) (f32.const 0) (f32.const 0)) (i32.const 0))
  (call $eq (call $set_velocity (local.get $id) (f32.const 0) (f32.const 0) (f32.const 0)) (i32.const 0))
  (call $eq (call $set_health (local.get $id) (f32.const 0)) (i32.const 0))
  (call $eq (call $destroy (local.get $id)) (i32.const 0)))

(func $check
  (local $id i32) (local $p i32) (local $i i32)
  (local.set $p (global.get $output))
  (call $eq (local.get $p) (i32.const 0x90000))
  (call $eq (memory.size) (i32.const 17))
  (call $eq (memory.grow (i32.const 1)) (i32.const -1))
  (i32.store (i32.const 0x8fffc) (i32.const 0xfeedface))
  (i32.store (local.get $p) (i32.const -1))
  (call $eq (call $tick (f32.const 1)) (i32.const 0))
  (call $eq (i32.load (local.get $p)) (i32.const -1))
  (call $reject (i32.const 0))

  ;; Independent first/last reference words for one 1/60 s step. A canary
  ;; immediately after the 10,000th record must survive this partial pack.
  (i32.store offset=320000 (local.get $p) (i32.const -1))
  (call $eq (call $populate (i32.const 0x12345678)) (i32.const 10000))
  (call $eq (call $populate (i32.const 0)) (i32.const 0))
  (call $eq (call $tick (f32.const 0.016666667)) (i32.const 10000))
  (call $eq (i32.load (local.get $p)) (i32.const 0x3eeb36ba))
  (call $eq (i32.load offset=12 (local.get $p)) (i32.const 0x42b6dbb8))
  (call $eq (i32.load offset=28 (local.get $p)) (i32.const 0x10000))
  (call $eq (i32.load offset=319968 (local.get $p)) (i32.const 0x3f689302))
  (call $eq (i32.load offset=319988 (local.get $p)) (i32.const 0xbba19800))
  (call $eq (i32.load offset=319996 (local.get $p)) (i32.const 0x1270f))
  (call $eq (i32.load offset=320000 (local.get $p)) (i32.const -1))
  (call $reject (i32.const 0x12710))

  ;; Fill through the final byte of memory. Check every ID in slot order.
  (local.set $i (i32.const 10000))
  (loop $fill
    (local.set $id (call $create))
    (call $eq (local.get $id) (i32.add (i32.const 0x10000) (local.get $i)))
    (call $complete (local.get $id))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $fill (i32.lt_u (local.get $i) (i32.const 16384))))
  (call $eq (call $create) (i32.const 0))
  (call $reject (i32.const 0x14000))
  (call $reject (i32.const -1))
  (call $eq (call $tick (f32.const 0.5)) (i32.const 16384))
  (local.set $i (i32.const 0))
  (loop $records
    (call $eq (i32.load offset=28 (i32.add (local.get $p) (i32.mul (local.get $i) (i32.const 32))))
              (i32.add (i32.const 0x10000) (local.get $i)))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br_if $records (i32.lt_u (local.get $i) (i32.const 16384))))
  (call $eq (i32.load (i32.const 0x10ffe0)) (i32.const 0x40000000))
  (call $eq (i32.load (i32.const 0x10fffc)) (i32.const 0x13fff))

  ;; Free two slots, then reacquire them in reverse order. A guessed future
  ;; generation on a dead slot and the old ID after reuse are both invalid.
  (call $eq (call $destroy (i32.const 0x10000)) (i32.const 1))
  (call $reject (i32.const 0x10000))
  (call $reject (i32.const 0x20000))
  (call $eq (call $destroy (i32.const 0x10001)) (i32.const 1))
  (call $eq (call $create) (i32.const 0x20001))
  (call $eq (call $create) (i32.const 0x20000))
  (call $eq (call $pack) (i32.const 16382))
  (call $eq (i32.load offset=28 (local.get $p)) (i32.const 0x10002))
  (call $complete (i32.const 0x20001))
  (call $complete (i32.const 0x20000))
  (call $reject (i32.const 0x10000))
  (call $eq (call $remove (i32.const 0x20000) (i32.const 2)) (i32.const 1))
  (call $eq (call $remove (i32.const 0x20000) (i32.const 2)) (i32.const 0))
  (call $eq (call $remove (i32.const 0x20000) (i32.const 3)) (i32.const 0))
  (call $eq (call $remove (i32.const 0x20001) (i32.const 4)) (i32.const 1))
  (call $eq (call $tick (f32.const 1)) (i32.const 16382))
  (call $eq (call $set_velocity (i32.const 0x20000) (f32.const 0) (f32.const 0) (f32.const 0)) (i32.const 1))
  (call $eq (call $set_health (i32.const 0x20001) (f32.const 1)) (i32.const 1))
  (call $eq (call $pack) (i32.const 16384))
  (call $eq (i32.load (local.get $p)) (i32.const 0x3f800000))
  (call $eq (i32.load offset=28 (local.get $p)) (i32.const 0x20000))
  (call $eq (i32.load offset=32 (local.get $p)) (i32.const 0x40400000))

  ;; Exhaust slot zero through the public lifecycle. There is no free slot
  ;; left at generation 0xffff and generation one must never reappear.
  (local.set $id (i32.const 0x20000))
  (loop $cycle
    (call $eq (call $destroy (local.get $id)) (i32.const 1))
    (local.set $id (i32.add (local.get $id) (i32.const 0x10000)))
    (call $eq (call $create) (local.get $id))
    (br_if $cycle (local.get $id)))
  (call $reject (i32.const 0xffff0000))
  (call $reject (i32.const 0x10000))
  (call $eq (call $pack) (i32.const 16383))
  (call $eq (i32.load (i32.const 0x8fffc)) (i32.const 0xfeedface)))
