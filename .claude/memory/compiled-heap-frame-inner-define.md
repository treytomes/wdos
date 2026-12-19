---
name: compiled-heap-frame-inner-define
description: Fixed compiled heap-frame rewind bug — stable initializers must not overwrite assigned bindings
metadata:
  node_type: memory
  type: project
  originSessionId: a6d488d1-a524-4c63-9c47-e8a8f178c9a4
  modified: 2026-12-18
---

Found 2026-12-17 writing Track I's `lib/xml.lisp`. In the compiled runtime only,
this fails at depth while the reference evaluator answers 1:

```lisp
(define (f k) (let loop ((acc 0)) (define (add x) (+ acc x))
  (if (= k 0) (add 1) (add (f (- k 1))))))
(f 2000)   ; formerly compiled: object is not applicable: #<unspecified>
```

The same shape with `(let ((add (lambda (x) ...))) ...)` works. It shows up only
past the frames-on-heap mark (E11), so shallow tests pass. Inside a `guard`, a
64-deep XML document was enough to trigger it.

**Why:** library code that passes shallow paces can fail on real nested input in
the compiled REPL, and the error doesn't point at the cause.

**Fixed 2026-12-18:** `%gen`'s `let` rewind optimization in
`lib/compiler/compile.lisp` reran stable initializers for unboxed bindings,
without checking whether the binding was assigned. Internal `define` lowers
to an unspecified initializer followed by assignment; rewind reset the saved
procedure to unspecified and skipped the assignment. Ordinary mutable `let`
bindings could also lose their saved values. A stable initializer is now rerun
only for an unassigned binding (which also cannot be boxed).

`tests/compiler/sessions/heap-inner-define.lisp` covers shallow/deep/repeated
calls, captured locals, scalar definitions, mutual/self-recursive helpers and
mutable `let`. `tools/paces-wasm.mjs` compares with the reference and forces a
test-only depth mark of 30 as well as the default. All five heap-filtered
checks pass, including the existing handler/unwind/restart/parameter checks.
The actual worker reproduction above returns 1 in both evaluators. All 17 XML
checks, typecheck, and the existing compiled console-staging-scratch debugger
continuation regression pass.

Both Wasm artifacts were rebuilt with `npm run compiler -- --from-scratch`:
the old seed otherwise compiles the first runtime with the old optimization,
so the normal two-stage rebuild initially reports no fixpoint. The rebuilt
seed passes `npm run compiler -- --check`. Existing runtime `%break` scratch
preservation is retained, and no stack/frame/journal/fuel budgets changed.
The XML helper-hoisting workaround remains, but is no longer required for
this bug. This does not certify broader Track I or native hardware behavior.
Related: [[reference-apply-map-arity]].
