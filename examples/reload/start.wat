;; Test fixture. An implicit initializer would write before trapping.
(func $unsafe
  (i32.store (i32.const 0) (i32.const -1))
  unreachable)
(start $unsafe)
