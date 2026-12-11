---
name: committed-artifacts-regenerate
description: After changing lib/compiler/, src/, public/ or assets/, rerun npm run compiler and npm run shell, or the paces fail
metadata:
  type: project
---

Two committed artifacts are derived from source, and the paces check that they match it:

- **The compiler seed**, `assets/wasm/wdos-runtime.wasm` and `wdos-compiler.wasm` (E6,
  2026-12-10). Any change to `lib/compiler/*.lisp` needs `npm run compiler`. That
  rebuilds the seed from the committed one, and writes it only if it compiles itself
  unchanged. `--from-scratch` starts from the reference evaluator; `--check` only
  verifies. The paces in `tools/paces-wasm.mjs` ("the compiler compiles itself") fail
  until it is run.
  - "no fixpoint" from a plain `npm run compiler` is expected when the change alters
    code the compiler emits *into its own build*. For example, on 2026-12-11
    `%enter-load` gained a path argument, and compile.lisp splices in wasm.lisp. The
    old seed compiles the new compiler the old way, so it takes one more generation to
    settle. Run `npm run compiler -- --from-scratch` (about 10 s), then `--check`.
- **The offline shell's cache version** in `public/sw.js`, a hash of every precached
  file. That covers `src/`, `public/`, the seed and parts of `lib/`. Any change there
  needs `npm run shell`, or `tools/paces-pwa.mjs` fails ("the cache version matches").
  So a compiler change needs `npm run compiler` *then* `npm run shell`.

**Why:** the page boots the committed modules, and CI needs no rebuild step, so stale
artifacts would ship silently without these paces.

**How to apply:** after editing those areas, run the two commands in that order
before the full `npm run paces`. Also: a compile-time `load` whose file fails to
*read* silently becomes a runtime load. The fixpoint pace catches it, but elsewhere
it can hide a read error. See also [[browser-testing-service-worker]].
