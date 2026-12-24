;; Both scopes name a local block @.skip. The outer label travels as an
;; argument so the inner block cannot capture the negative-value branch.

(; Text here is inert, including nested (; @unknown ;) comments.
%use not_a_call
;)
(module
  (func $sum (export "sum @literal \"values\"") (result i32) (local $s i32) (local $v i32)
    (block $__pp1_skip
      (local.set $v (i32.const 0x28))
      (block $__pp2_skip
        (br_if $__pp2_skip (i32.ge_s (local.get $v) (i32.const 0)))
        (br $__pp1_skip))
      (local.set $s (i32.add (local.get $s) (local.get $v))))
    (block $__pp3_skip
      (local.set $v (i32.const -7))
      (block $__pp4_skip
        (br_if $__pp4_skip (i32.ge_s (local.get $v) (i32.const 0)))
        (br $__pp3_skip))
      (local.set $s (i32.add (local.get $s) (local.get $v))))
    (block $__pp5_skip
      (local.set $v (i32.add (i32.const 1) (i32.const 1)))
      (block $__pp6_skip
        (br_if $__pp6_skip (i32.ge_s (local.get $v) (i32.const 0)))
        (br $__pp5_skip))
      (local.set $s (i32.add (local.get $s) (local.get $v))))
    (local.get $s))
  (func $verify
    (if (i32.ne (call $sum) (i32.const 42)) (then unreachable)))
  (start $verify))
