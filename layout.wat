;; A bounded storage-buffer layout generator. The CLI and browser use the
;; same parser, layout rules and emitters. No imports or dynamic allocation.
(module
  (memory (export "memory") 1 1)
  ;; [0,4096) constants, [4096,49152) output, [49152,57344) caller input.
  ;; The remaining 8 KiB holds 64-byte name slots and WAT symbol offsets.
  (global $output i32 (i32.const 4096))
  (global $input i32 (i32.const 49152))
  (global $records i32 (i32.const 57344))
  (global $fields i32 (i32.const 58368))
  (global $token i32 (i32.const 62464))
  (func (export "output_ptr") (result i32) (global.get $output))
  (func (export "input_ptr") (result i32) (global.get $input))
  (func $capacity (export "input_capacity") (result i32)
    (i32.sub (global.get $records) (global.get $input)))

  (data (i32.const 32)
    "struct Entity { position: vec3f, health: f32, velocity: vec3f, id: u32 }\00")
  (data (i32.const 128) "struct Pad { id: u32, position: vec3f }\00")
  (data (i32.const 192)
    "export const Pad = Object.freeze({\0a  id: 0,\0a  position: 16,\0a"
    "  stride: 32,\0a  align: 16\0a});\0a\00")

  ;; Each group has the same lane count, in float, signed, unsigned order.
  (data (i32.const 320)
    "f32\00i32\00u32\00vec2f\00vec2i\00vec2u\00"
    "vec3f\00vec3i\00vec3u\00vec4f\00vec4i\00vec4u\00\00")
  (data (i32.const 400) "struct\00")

  (global $start (mut i32) (i32.const 0))
  (global $pos (mut i32) (i32.const 0))
  (global $end (mut i32) (i32.const 0))
  (global $mark (mut i32) (i32.const 0))
  (global $error (mut i32) (i32.const 0))
  (global $line (mut i32) (i32.const 0))
  (global $column (mut i32) (i32.const 0))
  (global $record (mut i32) (i32.const 0))

  ;; Stable error numbers, each with a 64-byte message slot.
  (data (i32.const 1088) "unknown output mode\00")
  (data (i32.const 1152) "schema exceeds 8192 bytes\00")
  (data (i32.const 1216) "expected struct declaration\00")
  (data (i32.const 1280) "expected identifier starting with a letter\00")
  (data (i32.const 1344) "identifier exceeds 63 bytes\00")
  (data (i32.const 1408) "record name must match [A-Z][A-Za-z0-9]*\00")
  (data (i32.const 1472) "reserved name\00")
  (data (i32.const 1536) "duplicate record name\00")
  (data (i32.const 1600) "expected '{'\00")
  (data (i32.const 1664) "expected at least one field\00")
  (data (i32.const 1728) "duplicate field name\00")
  (data (i32.const 1792) "expected ':' after field name\00")
  (data (i32.const 1856) "unsupported field type\00")
  (data (i32.const 1920) "expected ',' or '}' after field type\00")
  (data (i32.const 1984) "too many declarations (16 records, 64 fields per record)\00")
  (data (i32.const 2048) "output exceeds 45056 bytes\00")
  (data (i32.const 2112) "duplicate WAT symbol after snake_case conversion\00")

  ;; WGSL specification, keywords and reserved words.
  ;; Use exact, case-sensitive matches. JS also needs Object, stride and align.
  (data (i32.const 2176)
    "alias\00break\00case\00const\00const_assert\00continue\00continuing\00default\00"
    "diagnostic\00discard\00else\00enable\00false\00fn\00for\00if\00let\00loop\00"
    "override\00requires\00return\00struct\00switch\00true\00var\00while\00"
    "NULL\00Self\00abstract\00active\00alignas\00alignof\00as\00asm\00asm_fragment\00"
    "async\00attribute\00auto\00await\00become\00cast\00catch\00class\00co_await\00"
    "co_return\00co_yield\00coherent\00column_major\00common\00compile\00compile_fragment\00"
    "concept\00const_cast\00consteval\00constexpr\00constinit\00crate\00debugger\00"
    "decltype\00delete\00demote\00demote_to_helper\00do\00dynamic_cast\00enum\00explicit\00"
    "export\00extends\00extern\00external\00fallthrough\00filter\00final\00finally\00"
    "friend\00from\00fxgroup\00get\00goto\00groupshared\00highp\00impl\00implements\00"
    "import\00inline\00instanceof\00interface\00layout\00lowp\00macro\00macro_rules\00"
    "match\00mediump\00meta\00mod\00module\00move\00mut\00mutable\00namespace\00new\00"
    "nil\00noexcept\00noinline\00nointerpolation\00non_coherent\00noncoherent\00"
    "noperspective\00null\00nullptr\00of\00operator\00package\00packoffset\00partition\00"
    "pass\00patch\00pixelfragment\00precise\00precision\00premerge\00priv\00protected\00"
    "pub\00public\00readonly\00ref\00regardless\00register\00reinterpret_cast\00require\00"
    "resource\00restrict\00self\00set\00shared\00sizeof\00smooth\00snorm\00static\00"
    "static_assert\00static_cast\00std\00subroutine\00super\00target\00template\00this\00"
    "thread_local\00throw\00trait\00try\00type\00typedef\00typeid\00typename\00typeof\00"
    "union\00unless\00unorm\00unsafe\00unsized\00use\00using\00varying\00virtual\00"
    "volatile\00wgsl\00where\00with\00writeonly\00yield\00Object\00stride\00align\00\00")

  (func (export "error_code") (result i32) (global.get $error))
  (func (export "error_line") (result i32) (global.get $line))
  (func (export "error_column") (result i32) (global.get $column))
  (func (export "error_message") (result i32)
    (i32.add (i32.const 1024) (i32.mul (global.get $error) (i32.const 64))))

  ;; Record only the first failure. Scan for its location on the error path.
  (func $fail (param $code i32) (local $p i32)
    (if (global.get $error) (then return))
    (global.set $error (local.get $code))
    (global.set $line (i32.const 1))
    (global.set $column (i32.const 1))
    (local.set $p (global.get $start))
    (loop $each
      (if (i32.ge_u (local.get $p) (global.get $mark)) (then return))
      (if (i32.eq (i32.load8_u (local.get $p)) (i32.const 10))
        (then
          (global.set $line (i32.add (global.get $line) (i32.const 1)))
          (global.set $column (i32.const 1)))
        (else (global.set $column (i32.add (global.get $column) (i32.const 1)))))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br $each)))

  ;; String operations only see our terminated constants or copied tokens.
  (func $length (param $p i32) (result i32) (local $n i32)
    (loop $each
      (if (i32.load8_u (i32.add (local.get $p) (local.get $n)))
        (then (local.set $n (i32.add (local.get $n) (i32.const 1))) (br $each))))
    (local.get $n))
  (func $equal (param $a i32) (param $b i32) (result i32) (local $c i32)
    (loop $each
      (local.set $c (i32.load8_u (local.get $a)))
      (if (i32.ne (local.get $c) (i32.load8_u (local.get $b))) (then (return (i32.const 0))))
      (if (local.get $c)
        (then
          (local.set $a (i32.add (local.get $a) (i32.const 1)))
          (local.set $b (i32.add (local.get $b) (i32.const 1)))
          (br $each))))
    (i32.const 1))
  (func $lookup (param $p i32) (param $word i32) (result i32) (local $index i32)
    (loop $each
      (if (i32.eqz (i32.load8_u (local.get $p))) (then (return (i32.const -1))))
      (if (call $equal (local.get $p) (local.get $word)) (then (return (local.get $index))))
      (local.set $p (i32.add (local.get $p) (i32.add (call $length (local.get $p)) (i32.const 1))))
      (local.set $index (i32.add (local.get $index) (i32.const 1)))
      (br $each))
    unreachable)

  ;; The input is length-delimited. EOF is distinct from an embedded NUL.
  (func $peek (result i32)
    (if (i32.ge_u (global.get $pos) (global.get $end)) (then (return (i32.const -1))))
    (i32.load8_u (global.get $pos)))
  (func $next
    (global.set $pos (i32.add (global.get $pos) (i32.const 1))))
  (func $skip (local $c i32)
    (loop $space
      (local.set $c (call $peek))
      (if (i32.or (i32.or (i32.eq (local.get $c) (i32.const 32)) (i32.eq (local.get $c) (i32.const 9)))
                  (i32.or (i32.eq (local.get $c) (i32.const 10)) (i32.eq (local.get $c) (i32.const 13))))
        (then (call $next) (br $space)))
      (if (i32.eq (local.get $c) (i32.const 47))
        (then
          (call $next)
          (if (i32.eq (call $peek) (i32.const 47))
            (then
              (loop $comment
                (call $next)
                (local.set $c (call $peek))
                (br_if $comment (i32.and (i32.ge_s (local.get $c) (i32.const 0))
                                         (i32.ne (local.get $c) (i32.const 10)))))
              (br $space)))
          (global.set $pos (i32.sub (global.get $pos) (i32.const 1))))))
    (global.set $mark (global.get $pos)))
  (func $eat (param $byte i32) (result i32)
    (call $skip)
    (if (i32.ne (call $peek) (local.get $byte)) (then (return (i32.const 0))))
    (call $next)
    (i32.const 1))
  (func $letter (param $c i32) (result i32)
    (i32.lt_u (i32.sub (i32.or (local.get $c) (i32.const 32)) (i32.const 97)) (i32.const 26)))
  (func $word (param $dst i32) (local $c i32) (local $n i32)
    (call $skip)
    (if (i32.eqz (call $letter (call $peek))) (then (call $fail (i32.const 4)) return))
    (loop $each
      (call $next)
      (local.set $c (call $peek))
      (br_if $each
        (i32.or (call $letter (local.get $c))
          (i32.or (i32.eq (local.get $c) (i32.const 95))
                  (i32.lt_u (i32.sub (local.get $c) (i32.const 48)) (i32.const 10))))))
    (local.set $n (i32.sub (global.get $pos) (global.get $mark)))
    (if (i32.ge_u (local.get $n) (i32.const 64)) (then (call $fail (i32.const 5)) return))
    (memory.copy (local.get $dst) (global.get $mark) (local.get $n))
    (i32.store8 (i32.add (local.get $dst) (local.get $n)) (i32.const 0)))

  ;; Record names have no underscores, so Record_field is unambiguous.
  (func $name (param $base i32) (param $dst i32) (param $isRecord i32) (local $p i32)
    (call $word (local.get $dst))
    (if (global.get $error) (then return))
    (if (local.get $isRecord)
      (then
        (if (i32.gt_u (i32.load8_u (local.get $dst)) (i32.const 90))
          (then (call $fail (i32.const 6)) return))
        (local.set $p (local.get $dst))
        (loop $scan
          (if (i32.eq (i32.load8_u (local.get $p)) (i32.const 95))
            (then (call $fail (i32.const 6)) return))
          (local.set $p (i32.add (local.get $p) (i32.const 1)))
          (br_if $scan (i32.load8_u (local.get $p))))))
    (if (i32.ge_s (call $lookup (i32.const 2176) (local.get $dst)) (i32.const 0))
      (then (call $fail (i32.const 7)) return))
    (local.set $p (local.get $base))
    (loop $previous
      (if (i32.eq (local.get $p) (local.get $dst)) (then return))
      (if (call $equal (local.get $p) (local.get $dst))
        (then (call $fail (select (i32.const 8) (i32.const 11) (local.get $isRecord))) return))
      (local.set $p (i32.add (local.get $p) (i32.const 64)))
      (br $previous)))

  ;; Modes 0 and 3 share the same numeric stores. Only their wrappers differ.
  (global $mode (mut i32) (i32.const 0))
  (global $qualified (mut i32) (i32.const 0))
  (global $out (mut i32) (i32.const 4096))
  (global $cursor (mut i32) (i32.const 0))
  (global $alignment (mut i32) (i32.const 4))
  (func $put (param $c i32)
    (if (i32.ge_u (global.get $out) (global.get $input))
      (then (call $fail (i32.const 16)) return))
    (i32.store8 (global.get $out) (local.get $c))
    (global.set $out (i32.add (global.get $out) (i32.const 1))))
  (func $text (param $p i32) (local $c i32)
    (loop $each
      (if (i32.eqz (local.tee $c (i32.load8_u (local.get $p)))) (then return))
      (call $put (local.get $c))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br $each)))
  (func $number (param $n i32)
    (if (i32.ge_u (local.get $n) (i32.const 10))
      (then (call $number (i32.div_u (local.get $n) (i32.const 10)))))
    (call $put (i32.add (i32.const 48) (i32.rem_u (local.get $n) (i32.const 10)))))
  (func $align (param $a i32)
    ;; Round cursor up to a power of two.
    (global.set $cursor
      (i32.and (i32.add (global.get $cursor) (i32.sub (local.get $a) (i32.const 1)))
               (i32.sub (i32.const 0) (local.get $a)))))

  (data (i32.const 416) "(module\0a  (memory (export \"memory\") 1)\0a\00")
  (data (i32.const 464) "  (func (export \"set_\00")
  (data (i32.const 488) "  (func $store_\00")
  (data (i32.const 508) "\")\00")
  (data (i32.const 512) " (param i32\00")
  (data (i32.const 528) " f32\00")
  (data (i32.const 536) " i32\00")
  (data (i32.const 544) ")\0a\00")
  (data (i32.const 552) "    (f32.store offset=\00")
  (data (i32.const 576) "    (i32.store offset=\00")
  (data (i32.const 600) " (local.get 0) (local.get \00")
  (data (i32.const 632) "))\0a\00")
  (data (i32.const 640) "  )\0a\00")
  (data (i32.const 648) "  (global $\00")
  (data (i32.const 664) "entity\00")
  (data (i32.const 672) "_stride i32 (i32.const \00")
  ;; Split lower-to-upper transitions and the last capital of an acronym
  ;; before a lowercase letter, e.g. GPUBuffer.viewID -> gpu_buffer_view_id.
  (func $upper (param $c i32) (result i32)
    (i32.lt_u (i32.sub (local.get $c) (i32.const 65)) (i32.const 26)))
  (func $snake_case (param $p i32) (local $prev i32) (local $c i32) (local $sep i32)
    (loop $each
      (if (i32.eqz (local.tee $c (i32.load8_u (local.get $p)))) (then return))
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (if (i32.eq (local.get $c) (i32.const 95))
        (then (local.set $sep (i32.const 1)) (br $each)))
      (if (call $upper (local.get $c))
        (then
          (if (i32.or (i32.eqz (call $upper (local.get $prev)))
                      (i32.lt_u (i32.sub (i32.load8_u (local.get $p)) (i32.const 97)) (i32.const 26)))
            (then (local.set $sep (i32.const 1))))))
      (if (i32.and (local.get $sep) (i32.ne (local.get $prev) (i32.const 0)))
        (then (call $put (i32.const 95))))
      (call $put (i32.or (local.get $c) (i32.const 32)))
      (local.set $prev (local.get $c))
      (local.set $sep (i32.const 0))
      (br $each)))

  ;; At most 16 * (64 setters + 1 stride) two-byte offsets fit at 62528.
  ;; Compare the actual emitted spelling including its terminating delimiter.
  (global $symbols_end (mut i32) (i32.const 62528))
  (func $check_symbol (param $start i32) (local $slot i32) (local $a i32) (local $b i32)
    (if (global.get $error) (then return))
    (local.set $slot (i32.const 62528))
    (block $new
      (loop $previous
        (br_if $new (i32.eq (local.get $slot) (global.get $symbols_end)))
        (local.set $a (i32.load16_u (local.get $slot)))
        (local.set $b (local.get $start))
        (local.set $slot (i32.add (local.get $slot) (i32.const 2)))
        (loop $compare
          (br_if $previous (i32.ne (i32.load8_u (local.get $a)) (i32.load8_u (local.get $b))))
          (local.set $a (i32.add (local.get $a) (i32.const 1)))
          (local.set $b (i32.add (local.get $b) (i32.const 1)))
          (br_if $compare (i32.lt_u (local.get $b) (global.get $out))))
        (call $fail (i32.const 17))
        return))
    (i32.store16 (local.get $slot) (local.get $start))
    (global.set $symbols_end (i32.add (local.get $slot) (i32.const 2))))

  (func $setter (param $name i32) (param $lanes i32) (param $integer i32)
    (local $i i32) (local $internal i32) (local $start i32)
    (local.set $internal (i32.eq (global.get $mode) (i32.const 3)))
    (call $text (select (i32.const 488) (i32.const 464) (local.get $internal)))
    (local.set $start (global.get $out))
    (if (global.get $qualified)
      (then (call $snake_case (global.get $record)) (call $put (i32.const 95))))
    (call $snake_case (local.get $name))
    (if (i32.eqz (local.get $internal)) (then (call $text (i32.const 508))))
    (call $text (i32.const 512))
    (call $check_symbol (local.get $start))
    (loop $param
      (call $text (select (i32.const 536) (i32.const 528) (local.get $integer)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $param (i32.lt_u (local.get $i) (local.get $lanes))))
    (call $text (i32.const 544))
    (local.set $i (i32.const 0))
    (loop $lane
      (call $text (select (i32.const 576) (i32.const 552) (local.get $integer)))
      (call $number (i32.add (global.get $cursor) (i32.mul (local.get $i) (i32.const 4))))
      (call $text (i32.const 600))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (call $number (local.get $i))
      (call $text (i32.const 632))
      (br_if $lane (i32.lt_u (local.get $i) (local.get $lanes))))
    (call $text (i32.const 640)))

  (data (i32.const 704) "export const \00")
  (data (i32.const 720) " = Object.freeze({\0a\00")
  (data (i32.const 744) "struct \00")
  (data (i32.const 752) " {\0a\00")
  (data (i32.const 760) "  \00")
  (data (i32.const 768) ": \00")
  (data (i32.const 776) ",\0a\00")
  (data (i32.const 784) "  stride: \00")
  (data (i32.const 800) ",\0a  align: \00")
  (data (i32.const 816) "\0a});\0a\00")
  (data (i32.const 824) "}\0a\00")

  ;; State mode emits watpp constants and a single canonical layout section.
  ;; WABT concatenates the quoted fragments after watpp removes directives.
  (data (i32.const 832) "(@custom \"wattoolkit.layout\"\0a\00")
  (data (i32.const 864) "%const \00")
  (data (i32.const 872) "  \"\00")
  (data (i32.const 880) "\"\0a\00")
  (data (i32.const 888) "stride\00")
  (func $constant (param $name i32)
    (call $text (i32.const 864))
    (call $text (global.get $record))
    (call $put (i32.const 95))
    (call $text (local.get $name))
    (call $put (i32.const 32))
    (call $number (global.get $cursor))
    (call $put (i32.const 10)))

  (func $state_field (param $name i32)
    (call $constant (local.get $name))
    (call $text (i32.const 872))
    (call $text (local.get $name))
    (call $put (i32.const 58))
    (call $text (global.get $token))
    (call $put (i32.const 64))
    (call $number (global.get $cursor))
    (call $put (i32.const 44))
    (call $text (i32.const 880)))

  ;; Luaua modules return a table of factories. Keep literal name/format
  ;; pairs so the type checker can infer each factory's row type.
  (data (i32.const 896) "--!strict\0areturn {\0a\00")
  (data (i32.const 920) " = record.define({\0a\00")
  (data (i32.const 944) "    {\"\00")
  (data (i32.const 952) "\", \"\00")
  (data (i32.const 960) "\"},\0a\00")
  (data (i32.const 968) "  }),\0a\00")

  (func $begin
    (global.set $cursor (i32.const 0))
    (global.set $alignment (i32.const 4))
    (if (i32.eq (global.get $mode) (i32.const 5))
      (then
        (call $text (i32.const 760))
        (call $text (global.get $record))
        (call $text (i32.const 920))))
    (if (i32.eq (global.get $mode) (i32.const 4))
      (then
        (call $text (i32.const 872))
        (call $text (global.get $record))
        (call $put (i32.const 123))
        (call $text (i32.const 880))))
    (if (i32.eq (global.get $mode) (i32.const 1))
      (then
        (call $text (i32.const 704))
        (call $text (global.get $record))
        (call $text (i32.const 720))))
    (if (i32.eq (global.get $mode) (i32.const 2))
      (then
        (call $text (i32.const 744))
        (call $text (global.get $record))
        (call $text (i32.const 752)))))

  (func $field (param $name i32) (param $kind i32)
    (local $lanes i32) (local $size i32) (local $a i32)
    ;; Each 32-bit lane takes four bytes. A vec3 takes 12 but aligns to 16.
    ;; At most 64 fields x 16 bytes, so even a padded record fits in one page.
    (local.set $lanes (i32.add (i32.div_u (local.get $kind) (i32.const 3)) (i32.const 1)))
    (local.set $size (i32.mul (i32.const 4) (local.get $lanes)))
    (local.set $a (select (i32.const 16) (local.get $size) (i32.eq (local.get $lanes) (i32.const 3))))
    (if (i32.gt_u (local.get $a) (global.get $alignment))
      (then (global.set $alignment (local.get $a))))
    (call $align (local.get $a))
    (if (i32.eq (global.get $mode) (i32.const 5))
      (then
        (call $text (i32.const 944))
        (call $text (local.get $name))
        (call $text (i32.const 952))
        (call $text (global.get $token))
        (call $text (i32.const 960))))
    (if (i32.eq (global.get $mode) (i32.const 4))
      (then (call $state_field (local.get $name))))
    (if (i32.or (i32.eqz (global.get $mode)) (i32.eq (global.get $mode) (i32.const 3)))
      (then (call $setter (local.get $name) (local.get $lanes) (i32.rem_u (local.get $kind) (i32.const 3)))))
    (if (i32.or (i32.eq (global.get $mode) (i32.const 1)) (i32.eq (global.get $mode) (i32.const 2)))
      (then
        (call $text (i32.const 760))
        (call $text (local.get $name))
        (call $text (i32.const 768))
        (if (i32.eq (global.get $mode) (i32.const 1))
          (then (call $number (global.get $cursor)))
          (else (call $text (global.get $token))))
        (call $text (i32.const 776))))
    (global.set $cursor (i32.add (global.get $cursor) (local.get $size))))

  (func $finish (local $start i32)
    (call $align (global.get $alignment))
    (if (i32.eq (global.get $mode) (i32.const 5))
      (then (call $text (i32.const 968))))
    (if (i32.eq (global.get $mode) (i32.const 4))
      (then
        (call $constant (i32.const 888))
        (call $text (i32.const 872))
        (call $put (i32.const 125))
        (call $number (global.get $cursor))
        (call $put (i32.const 47))
        (call $number (global.get $alignment))
        (call $text (i32.const 880))))
    (if (i32.eq (global.get $mode) (i32.const 1))
      (then
        (call $text (i32.const 784))
        (call $number (global.get $cursor))
        (call $text (i32.const 800))
        (call $number (global.get $alignment))
        (call $text (i32.const 816))))
    (if (i32.eq (global.get $mode) (i32.const 2)) (then (call $text (i32.const 824))))
    (if (i32.eq (global.get $mode) (i32.const 3))
      (then
        (call $text (i32.const 648))
        (local.set $start (global.get $out))
        (call $snake_case (select (global.get $record) (i32.const 664) (global.get $qualified)))
        (call $text (i32.const 672))
        (call $check_symbol (local.get $start))
        (call $number (global.get $cursor))
        (call $text (i32.const 632)))))

  ;; Read one named record. Its field symbols can be reused by the next one.
  (func $declaration (local $name i32) (local $kind i32)
    (call $word (global.get $token))
    (if (global.get $error) (then return))
    (if (i32.eqz (call $equal (global.get $token) (i32.const 400)))
      (then (call $fail (i32.const 3)) return))
    (call $name (global.get $records) (global.get $record) (i32.const 1))
    (if (global.get $error) (then return))
    (if (i32.eqz (call $eat (i32.const 123))) (then (call $fail (i32.const 9)) return))
    (if (call $eat (i32.const 125)) (then (call $fail (i32.const 10)) return))
    (call $begin)
    (local.set $name (global.get $fields))
    (block $done
      (loop $fields
        (if (i32.ge_u (local.get $name) (global.get $token))
          (then (call $fail (i32.const 15)) return))
        (call $name (global.get $fields) (local.get $name) (i32.const 0))
        (if (global.get $error) (then return))
        (if (i32.eqz (call $eat (i32.const 58))) (then (call $fail (i32.const 12)) return))
        (call $word (global.get $token))
        (if (global.get $error) (then return))
        (local.set $kind (call $lookup (i32.const 320) (global.get $token)))
        (if (i32.lt_s (local.get $kind) (i32.const 0)) (then (call $fail (i32.const 13)) return))
        (call $field (local.get $name) (local.get $kind))
        (if (global.get $error) (then return))
        (br_if $done (call $eat (i32.const 125)))
        (if (i32.eqz (call $eat (i32.const 44))) (then (call $fail (i32.const 14)) return))
        (br_if $done (call $eat (i32.const 125)))
        (local.set $name (i32.add (local.get $name) (i32.const 64)))
        (br $fields)))
    (call $finish))

  ;; Named factory properties do not retain insertion order in Luaua.
  (data (i32.const 976) "  __order = {\00")
  (data (i32.const 992) ", \00")
  (data (i32.const 996) "},\0a\00")
  (func $record_order (local $p i32)
    (call $text (i32.const 976))
    (local.set $p (global.get $records))
    (loop $each
      (call $put (i32.const 34))
      (call $text (local.get $p))
      (call $put (i32.const 34))
      (local.set $p (i32.add (local.get $p) (i32.const 64)))
      (if (i32.lt_u (local.get $p) (global.get $record))
        (then (call $text (i32.const 992)) (br $each))))
    (call $text (i32.const 996)))

  (func $build (param $format i32) (param $p i32) (param $n i32) (param $named i32) (result i32)
    (global.set $error (i32.const 0))
    (global.set $line (i32.const 0))
    (global.set $column (i32.const 0))
    (global.set $start (local.get $p))
    (global.set $pos (local.get $p))
    (global.set $mark (local.get $p))
    (global.set $mode (local.get $format))
    (global.set $qualified (local.get $named))
    (global.set $out (global.get $output))
    (global.set $symbols_end (i32.const 62528))
    (global.set $record (global.get $records))
    (if (i32.gt_u (local.get $format) (i32.const 5))
      (then (call $fail (i32.const 1)) (return (i32.const 0))))
    (if (i32.gt_u (local.get $n) (call $capacity))
      (then
        (global.set $mark (i32.add (local.get $p) (call $capacity)))
        (call $fail (i32.const 2))
        (return (i32.const 0))))
    (global.set $end (i32.add (local.get $p) (local.get $n)))
    (call $skip)
    (if (i32.eq (global.get $pos) (global.get $end))
      (then (call $fail (i32.const 3)) (return (i32.const 0))))
    (if (i32.eqz (global.get $mode)) (then (call $text (i32.const 416))))
    (if (i32.eq (global.get $mode) (i32.const 4)) (then (call $text (i32.const 832))))
    (if (i32.eq (global.get $mode) (i32.const 5)) (then (call $text (i32.const 896))))
    (loop $records
      (if (i32.ge_u (global.get $record) (global.get $fields))
        (then (call $fail (i32.const 15)) (return (i32.const 0))))
      (call $declaration)
      (if (global.get $error) (then (return (i32.const 0))))
      (global.set $record (i32.add (global.get $record) (i32.const 64)))
      (call $skip)
      (br_if $records (i32.lt_u (global.get $pos) (global.get $end))))
    (if (i32.eq (global.get $mode) (i32.const 5))
      (then
        (if (global.get $qualified) (then (call $record_order)))
        (call $text (i32.const 824))))
    (if (i32.or (i32.eqz (global.get $mode)) (i32.eq (global.get $mode) (i32.const 4)))
      (then (call $text (i32.const 544))))
    (if (global.get $error) (then (return (i32.const 0))))
    (i32.sub (global.get $out) (global.get $output)))

  ;; Both entry points return a byte count at output_ptr(), or zero on error.
  ;; The built-in schema retains the original unqualified Entity setter ABI.
  (func (export "generate") (param $format i32) (result i32)
    (call $build (local.get $format) (i32.const 32) (call $length (i32.const 32)) (i32.const 0)))
  (func (export "generate_schema") (param $format i32) (param $n i32) (result i32)
    (call $build (local.get $format) (global.get $input) (local.get $n) (i32.const 1)))

  ;; Independent padding fixture. The vector starts at 16 and ends at 28.
  (func (export "check_padding") (result i32)
    (if (i32.eqz (call $build (i32.const 1) (i32.const 128) (call $length (i32.const 128)) (i32.const 1)))
      (then unreachable))
    (i32.store8 (global.get $out) (i32.const 0))
    (if (i32.eqz (call $equal (global.get $output) (i32.const 192))) (then unreachable))
    (global.get $cursor))
)
