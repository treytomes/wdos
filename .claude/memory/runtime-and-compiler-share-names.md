---
name: runtime-and-compiler-share-names
description: In a session the compiler links in as a line sharing global names with the runtime, so a runtime name the compiler also defines gets overwritten; runtime top-level values can only call procedures defined above them
metadata:
  type: project
---

Two traps when adding definitions to `lib/compiler/runtime.lisp`:

1. **Names are shared with the compiler.** In a session, `lib/compiler/` (compile.lisp,
   wasm.lisp, syntax-rules.lisp) is linked as a line of the runtime's own code, and a
   line's `define` sets the session's global of that name. A runtime procedure whose
   name the compiler also defines is replaced the moment the compiler links.
   - Whole programs (`compile` + `runCompiled`) still work, so the bug shows only in a
     session.
   - Symptom: every typed line, even `1`, loops until the JS heap runs out (WasmGC
     objects live on V8's heap).
   - It happened with `%compare`. The runtime's became `%num-compare`, since
     compile.lisp uses `%compare` to define comparison intrinsics.
   - Before adding a `%`-name, check it with `grep -n "(define (%name"` across
     `lib/compiler/*.lisp`.

2. **Top-level values run in file order.** A `(define x (f ...))` runs at start, and
   any procedure it reaches must be defined above it.
   - Bignum arithmetic reaches `%list->vector`, which is defined far down.
   - Symptom: "Maximum call stack size exceeded" inside wasm as soon as the runtime
     starts.
   - Write such constants as literals, as `%two-52` is.

**Why:** both cost a debugging session on floats and ratios (2026-12-10). Profiling a
wasm loop in a worker with `--cpu-prof` captured nothing useful. What found them was
bisecting: reverting edit groups, comparing a whole program with a session, and
intersecting the define lists.

**How to apply:** when a session misbehaves but `runCompiled` of the same code works,
suspect a name clash first. Related: [[editing-lisp-sources-safely]],
[[committed-artifacts-regenerate]].
