---
name: cog-lisp-reuse
description: What in ~/projects/cog-lisp is portable to wdos and what is Pharo-bound (surveyed 2026-12-10)
metadata:
  type: reference
---

`~/projects/cog-lisp` (remote `treytomes/cog-lisp`) runs on Pharo's Cog VM; its
runtime (numeric tower, GC, objects, hash tables) is Pharo's, so none of it runs in
wdos as is. Smalltalk interop is `[obj selector: arg]` and `(smalltalk Class)`.

Survey of `lib/` by interop density (2026-12-10):
- **Nearly pure Lisp, worth porting:** `compiler/syntax-rules.lisp` (194 lines, 3
  interop sites), `format.lisp` (499, 1), `pretty.lisp` (61, 0), `format-source.lisp`
  (350, 0), `test.lisp` (173, 2), `cl.lisp` (423, 2), `json.lisp` (116, 6),
  `compiler/reader.lisp` (639, 20).
- **Pharo-bound:** `compiler/compiler.lisp`, `codegen.lisp`, `opal.lisp` (scopes
  are Smalltalk dictionaries, output is a `CompiledMethod`), `ide.lisp`,
  `editor-services.lisp`.
- **Also reusable:** `tests/lisp/*.lisp` as a conformance target, `specs/` as the
  spec-first method, and the seeded self-hosting bootstrap as the model for a
  Lisp-written wdos compiler.

Related: [[lisp-driven-shell-goal]].
