# WAT macro processor

`watpp` expands macros in ordered source files and writes ordinary WAT. The [Luaua processor](../../macro.luau) runs in the same [embedding host](../../watpp.cpp) on the command line and in the browser. Only the processor is compiled as Luaua. WAT source files arrive as strings. WABT assembles and validates the expanded result.

## Run a complete example

Use the [toolkit prerequisites](../../README.md) and run these commands from the project root.

```sh
make macros
wasm-interp examples/macros/sum.wasm --run-all-exports
```

[guards.watm](guards.watm) defines two nested macros. [sum.watm](sum.watm) uses them to add 40, −7 and 2 while skipping negative inputs. Both macros name a block `@.skip`. Each call gets a distinct label, so the negative branch reaches the correct outer block. The module checks its own result, **42**, during instantiation.

Inspect `examples/macros/sum.expanded.wat` and `examples/macros/sum.map`. To use the [source explorer](index.html), activate Emscripten, run `make macros-web` and serve the repository root. Select any instruction, move with the arrow keys or jump to a function. The explorer expands both input files and compares the WAT and line map with the native build byte for byte.

To run the same expansion directly, use the two CLI modes with the same input order.

```sh
./watpp examples/macros/guards.watm examples/macros/sum.watm
./watpp -m examples/macros/guards.watm examples/macros/sum.watm
```

## Syntax

```wat
%const LIMIT 3
%string TITLE "limited"
%macro count_to n
(block @.done
  (loop @.next
    (br_if @.done (i32.ge_u (local.get $i) (i32.const @n)))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br @.next)))
%end

(module
  (func (export @TITLE) (result i32) (local $i i32)
    %use count_to @LIMIT
    (local.get $i)))
```

- Put each directive on its own line. Indent with spaces. End-of-line `;;` comments are allowed. The processor preserves ordinary WAT, including quoted strings, line comments and nested `(; … ;)` comments. It normalizes LF and CRLF input to LF and terminates each fragment's last line.
- `%const name value` binds a signed or unsigned integer token in decimal or `0x` hexadecimal. `%string name "text"` binds a quoted WAT literal with its original escapes. WABT checks numeric ranges and string escape syntax.
- `%macro name param ...` starts a template and `%end` finishes it in the same file. The body can contain ordinary WAT and nested `%use` calls. A macro definition cannot contain another definition. Names match `[A-Za-z_][A-Za-z_0-9]*` and are case sensitive. Definitions must exist by the time a call expands.
- `%use name arg ...` expands a template. Each argument is an atom, a quoted string or a balanced folded expression on that line. Separate arguments with whitespace. The processor substitutes arguments as text. Repeating an operand also repeats its evaluation at runtime.
- `@name` is a whole token. Parameters shadow constants and strings inside the current invocation. A parameter can supply the target of a nested call, as in `%use @action`. Substitution skips comments and quoted strings.
- `(@custom "name" @VALUE)` passes a WABT annotation through while expanding its arguments. Keep the opening parenthesis next to `@custom` and leave `custom` unbound. Assemble with `wat2wasm --enable-annotations` to retain [reload metadata](../reload/README.md#declare-the-contract).
- `@.name` creates a label local to the current invocation. Repeated references within the call resolve to the same WAT identifier. Pass a local label explicitly to branch to it from a nested macro. The prefix `$__pp` is reserved for generated names. Ordinary `$identifiers` keep their WAT meaning.

## Source locations and failures

Run `./watpp [-m] file ...` with paths in build order. Use `-` for stdin. Each input occupies its own line range and shares earlier definitions. A file cannot leave a block comment or macro open for the next file. The host supplies paths, so a macro has no file or process access.

Without `-m`, stdout contains expanded WAT. With `-m`, each output line gets one tab-separated row. The first column is the generated line number. The next pair is the source path and line that supplied the text. Further path and line pairs represent the enclosing calls, innermost first. Paths are recorded as supplied and must be free of tabs and newlines. Use relative paths for reproducible builds.

For a processor error, `watpp` reports the source path, one-based line and byte column, an `M` code and the call chain on stderr. It exits with a nonzero status and writes no partial expansion. For assembler errors, [assemble.sh](../../assemble.sh) adds the source line and call chain to WABT's diagnostic. The caret and column refer to the expanded WAT. An error past the final newline points back to the last expanded line. Failed assembly preserves the previous binary.

The build runs `watpp` independently for the WAT and the map. This lets parallel make rebuild either missing file. Always use the same inputs in the same order for both commands.

## Luaua API

Require the module from a script at the repository root. Create a fresh processor for each expansion. Both the file index and output array start at zero. Source line numbers start at one.

```luau
local createProcessor = require("./macro")
local addSource, expand = createProcessor()
addSource("%const ANSWER 42")
addSource("(i32.const @ANSWER)")
local wat, lines = expand()
assert(wat == "(i32.const 42)\n")
assert(lines[0].file == 1 and lines[0].line == 1)
```

Follow each location's `caller` link for nested expansions. Use `pcall` to catch a diagnostic table with `code`, `message`, `column` and `location`.

## Browser API

From a browser module at the project root, load [macro.js](../../macro.js) once. Each call starts with an empty definition table.

```js
import { createProcessor } from './macro.js';

const expand = await createProcessor();
const { wat, lines } = expand([
  { name: 'values.watm', text: '%const ANSWER 42' },
  { name: 'main.watm', text: '(func (result i32) (i32.const @ANSWER))' }
]);
```

`lines[i]` contains the source and call chain for generated line `i + 1` as an array of `{ file, line }` objects. Errors carry `code`, `file`, `line`, `column` and `trace`. The returned text and locations remain valid after the next call.

## Limits

These limits apply to one expansion across all files, in both hosts.

| Resource | Limit |
| --- | ---: |
| Input | 65,536 bytes and 4,096 lines |
| Definitions | 128 |
| Parameters per macro | 8 |
| Active calls | 16 |
| Total calls | 4,096 |
| Active argument text | 32,768 bytes |
| Expanded WAT | 262,144 bytes and 8,192 lines |

Recursive calls, malformed directives, missing names and exceeded limits are errors. `make check` runs the nested-label example, compares its [WAT](expected.wat) and [line map](expected.map) byte for byte with the original processor's outputs, exercises invalid input and assembly failures, and checks that plain WAT passes through unchanged.
