---
name: compiler-state-reentrant
description: The compiled compiler can re-enter compile-program during macro expansion; per-compile globals must be saved and restored
metadata:
  type: project
---

In the compiled compiler (not the reference evaluator), expanding a line's forms can
compile and run code, which calls `compile-program` again while the outer one is
mid-`let*`. A compile.lisp global set at the top of `compile-program` and read later
(e.g. `%weight`, the run function's frame weight) is then clobbered. The reference
evaluator runs expanders in JS, so it never re-enters, and the symptom is only the
pace "the reference evaluator, running lib/compiler/, writes the committed seed"
failing: one function body differs.

**Why:** found 2026-12-11 adding the depth mark (E11); the compiler line's `run`
weight came out 13 compiled vs 458 from the reference.

**How to apply:** set such state after expansion (after `resolved`), and restore the
outer value before `compile-program` returns. To find which body differs, parse the
code sections of `seed(true).compiler` against `assets/wasm/wdos-compiler.wasm`.
Related: [[runtime-and-compiler-share-names]].
