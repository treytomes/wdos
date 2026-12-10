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

The `%` names are the reference evaluator's (`src/cog/`): the hooks a cog-lisp
program reaches through Smalltalk, given to these files directly instead.

## wdos's own

Written for wdos, in the Lisp that cog-lisp and the reference evaluator share,
so either can run them. They use no Smalltalk and no `%` hook.

| File | What it is |
| --- | --- |
| `compiler/wasm.lisp` | the WebAssembly binary writer, the compiler's back end (TODO.md, E5): LEB128, IEEE floats from exact arithmetic, UTF-8 names, GC types and recursive groups, every instruction the runtime uses, and the module's sections in order. Its suite is `tests/compiler/wasm-encoder.lisp` |
| `compiler/compile.lisp` | the compiler: expansion, resolution and code generation in docs/runtime.md's representation. `compile-program` takes top-level forms and answers a module's bytes |
| `compiler/runtime.lisp` | the procedures a compiled program starts with, compiled into every module; the only source that uses the compiler's `%` intrinsics |
