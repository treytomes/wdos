---
name: reference-apply-map-arity
description: In the reference evaluator apply takes exactly two arguments and map takes one list; spread-argument apply or multi-list map errors only there
metadata:
  node_type: memory
  type: project
  originSessionId: a6d488d1-a524-4c63-9c47-e8a8f178c9a4
  modified: 2026-12-18T00:59:03.485Z
---

The reference evaluator's `apply` takes exactly `(apply f list)`, and its `map` takes one
list. `(apply f a b rest)` raises `apply: expected 2 arguments, got N`, and
`(map cons xs ys)` raises `map: expected 2 arguments, got 3`. The compiled runtime
accepts both, so a library that uses them works compiled and fails only in the
reference evaluator. Found 2026-12-17 writing Track I's pixel helpers.

**Why:** library code in `lib/` runs in both evaluators, and the paces run both, so
the failure surfaces late and reads like a logic bug.

**How to apply:** in `lib/` code write `(apply f (append (list a b) rest))` and pair
lists with a named `let` loop. When a pace's drawn result is unexpectedly empty, look
for an `error:` line the check's regex skipped past. Related:
[[runtime-and-compiler-share-names]].
