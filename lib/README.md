# lib — Lisp sources wdos runs

The files here are Lisp, in [cog-lisp](https://github.com/treytomes/cog-lisp)'s
dialect, which is the language of the wdos prompt (TODO.md, Track E). They are
laid out as cog-lisp lays out its own `lib/`, so a file that comes from there keeps
its path and a suite's `(load "../../lib/test.lisp")` finds it unchanged.

## Vendored from cog-lisp

From cog-lisp commit `f919499a0e3db6bfc0d775f9174ee488ee60c197` (MIT licence,
same owner). Each file is the upstream file with the edits below and nothing else;
every edit carries a `; wdos:` comment where it stands, so a diff against upstream
shows exactly these.

| File | Edits |
| --- | --- |
| `test.lisp` | `eval-all` reads and evaluates each form in Lisp instead of asking Smalltalk's compiler; `check-error-class` asks `%condition-kind?` instead of `isKindOf:` |
| `cl.lisp` | `boundp` asks `%global-bound?`; a condition type in `handler-case` and `handler-bind` names a condition kind, tested by `%condition-kind?`, instead of a Smalltalk class (`ZeroDivide` is the kind of an exact division by zero) |
| `compiler/syntax-rules.lisp` | a macro is `(%make-syntax name expander)` and an alias `(%make-alias id env)` instead of a `LispSyntax` and a `LispAlias`; `sr-unbound?` asks `%global-bound?` |
| `format.lisp` | its one `[format category: …]` send is commented out until `documentation-category` exists (TODO.md, E10) |
| `json.lisp` | `json-read` parses in Lisp (`%json-parse`, with `\u` escapes and surrogate pairs) instead of asking STON, and words its failure `json-read: <what> at offset N`; its two category sends are commented out |
| `pretty.lisp` | the `smalltalk-nil?` clause that printed `#<null>` is gone: no Smalltalk nil reaches a wdos program |
| `core.lisp` | its category sends are commented out; `documentation-categories` answers the sections of `documentation.lisp`, without Network, Smalltalk interop and Language server and with wdos's own; `[proc name]` becomes `(%procedure-name proc)` and setting a setter's documentation `(%set-procedure-documentation! proc doc)`; the section on the environment, `require-path` and `imports`, built on Pharo, is cut, with a note: wdos's evaluators give `library` and `require` themselves, `lib/` being the library path; `guard` is commented out, as wdos's tests its clauses where the condition was raised, as R7RS asks, where cog-lisp's `%guard` unwinds first; the lists and string prefixes are commented out, as wdos's built-ins follow SRFI 1 in full (several lists for `fold` and the rest, arity errors, each `c[ad]r` name in its own errors) |

The `%` names are the reference evaluator's (`src/cog/`): the hooks a cog-lisp
program reaches through Smalltalk, given to these files directly instead.

### Loaded, and not yet

`format.lisp` and `json.lisp` are built in, as cog-lisp's image has them:
the reference evaluator loads them when `createCog` makes it (unless the host
says `bare`), and the compiled runtime ends with `(require 'format)` and
`(require 'json)`, which the compiler puts in place, so their names are the
runtime's, as `car` is. A later `require` of either does nothing.

`pretty.lisp` loads with `(require 'pretty)`, in either evaluator; a whole
program the compiler builds has the library put in place, as a `load` of a
literal path is.

`core.lisp` loads at boot in the reference evaluator, before `format` and
`json`, after the macro expander it is written with: its derived forms,
`restart-case`, parameters and setters replace the evaluator's JavaScript
ones, which stay as the seed that loads them. Its hooks are the reference
evaluator's: `%restart-case`, `%dynamic-ref` and `%dynamic-bind` (cog-lisp's
primitives), and `%procedure-name` and `%set-procedure-documentation!`
(wdos's edits). The compiled runtime does not load it: the compiler compiles
every derived form itself, and `compiler/runtime.lisp` defines every
procedure it does.

The built-in libraries, and the macro expander, load with names of their own,
as the compiled runtime's are: a global they name is theirs while they load,
and what they define is then copied where a program sees it. So a program
that redefines `car` has its own, and `format`, `parameterize` and every
macro go on as before.

## wdos's own

Written for wdos, in the Lisp that cog-lisp and the reference evaluator share,
so either can run them. They use no Smalltalk and no `%` hook.

| File | What it is |
| --- | --- |
| `compiler/wasm.lisp` | the WebAssembly binary writer, the compiler's back end (TODO.md, E5): LEB128, IEEE floats from exact arithmetic, UTF-8 names, GC types and recursive groups, every instruction the runtime uses, and the module's sections in order. Its suite is `tests/compiler/wasm-encoder.lisp` |
| `compiler/compile.lisp` | the compiler: expansion, resolution and code generation in docs/runtime.md's representation. `compile-program` takes top-level forms and answers a module's bytes |
| `compiler/runtime.lisp` | the procedures a compiled program starts with, compiled into every module; the only source that uses the compiler's `%` intrinsics. It ends by requiring `format` and `json`, which makes them built in |
