# Host console batch codec

Only the default-console envelope codec is Lisp-authored here. The dispatcher, input ownership, explicit port controls, worker transport and kernel stay native. The public boundary is `src/fs/console-batch.js`. The independent original in `tools/fixtures/console-batch-original.mjs` is a test oracle, not a runtime fallback.

From a clean checkout (Node 24, npm):

1. `npm ci` then `npm run atlas`.
2. `npm run host -- --check` compares both generated files without writing. After intentional changes to `host/console-batch.lisp`, `tools/host-compiler.lisp`, the build driver or map code, use `npm run host`, review both artifacts, then run the comparison again.
3. `npm run shell` after changing cached code; `npm run shell -- --check` confirms the cache. `npm run site` assembles the browser build after the atlas is available.
4. `npm run paces -- --module host-js --module console --module pwa` and `npm run paces -- --module cog-kernel --check 'console batching'` are focused checks. `npm run verify` is the whole-project headless gate and includes the registered drift and regression checks.

`src/host/console-batch.js` and its `.map` are generated and versioned. **Do not regenerate or omit** the handwritten `runtime.js`, `numeric.js`, and `jobs.js` in the same directory. They implement dispatch, data and job boundaries, and adapters to reference numeric semantics. The emitter runs at build time; Acorn is a development dependency. Maps describe top-level source forms, not expression-level stacks. No other source module is registered for migration in this slice.
