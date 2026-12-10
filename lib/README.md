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
