---
name: compiled-heap-frame-inner-define
description: Compiled runtime bug — an internal define inside a named-let body is unspecified once deep recursion spills frames to the heap
metadata:
  node_type: memory
  type: project
  originSessionId: a6d488d1-a524-4c63-9c47-e8a8f178c9a4
  modified: 2026-12-18T01:20:55.263Z
---

Found 2026-12-17 writing Track I's `lib/xml.lisp`. In the compiled runtime only,
this fails at depth while the reference evaluator answers 1:

```lisp
(define (f k) (let loop ((acc 0)) (define (add x) (+ acc x))
  (if (= k 0) (add 1) (add (f (- k 1))))))
(f 2000)   ; compiled: object is not applicable: #<unspecified>
```

The same shape with `(let ((add (lambda (x) ...))) ...)` works. It shows up only
past the frames-on-heap mark (E11), so shallow tests pass. Inside a `guard`, a
64-deep XML document was enough to trigger it.

**Why:** library code that passes shallow paces can fail on real nested input in
the compiled REPL, and the error doesn't point at the cause.

**How to apply:** in `lib/` code don't put `define` inside a named-`let` body:
hoist the helper to the enclosing procedure body, or bind it with `let`. A fix in
the compiler or runtime was proposed as its own session and is not done yet.
Related: [[reference-apply-map-arity]].
