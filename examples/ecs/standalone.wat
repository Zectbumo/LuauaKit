;; One page per f32 plane, two pages of metadata, eight pages of output.
;; The free list contains only recycled slots. [used, capacity) is untouched.
(memory (export "memory") 17 17)
(global $base i32 (i32.const 0))
(global $output i32 (i32.const 0x90000))
