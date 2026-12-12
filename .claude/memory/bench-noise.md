---
name: bench-noise
description: Timing compiled-code builds on this laptop is noisy; compare the least of several interleaved runs
metadata:
  type: feedback
---

Single runs of the compiled-code benchmarks (`(fib 25)`, list building, `sort`) vary by 20–50% on this laptop: the same build gave 66 and 86 ms for `fib` minutes apart (2026-12-11, E11 resume work). Two single-run comparisons pointed the wrong way before a five-run test settled it.

**Why:** a decision to keep or revert a speed change rests on differences of 10–20%, smaller than the noise.

**How to apply:** run the builds being compared interleaved, five rounds or more, and compare the minimums. Keep each build's modules in its own scratchpad folder so they can be timed side by side. Related: [[compiler-state-reentrant]].
