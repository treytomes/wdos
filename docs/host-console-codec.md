# Lisp-authored host components

The default-console envelope codec is Lisp-authored. The dispatcher, input ownership, explicit port controls, worker transport and kernel stay native. The public boundary is `src/fs/console-batch.js`. The independent original in `tools/fixtures/console-batch-original.mjs` is a test oracle, not a runtime fallback.

From a clean checkout (Node 24, npm):

1. `npm ci` then `npm run atlas`.
2. `npm run host -- --check` compares every generated JavaScript file and source map without writing. After intentional changes to `host/*.lisp`, `tools/host-compiler.lisp`, the build driver or map code, use `npm run host`, review both artifacts, then run the comparison again.
3. `npm run shell` after changing cached code; `npm run shell -- --check` confirms the cache. `npm run site` assembles the browser build after the atlas is available.
4. `npm run paces -- --module host-js --module console --module pwa` and `npm run paces -- --module cog-kernel --check 'console batching'` are focused checks. `npm run verify` is the whole-project headless gate and includes the registered drift and regression checks.

The JavaScript modules and maps for `console-batch`, `view-settings` and `audio-sleep-policy` in `src/host/` are generated and versioned. **Do not regenerate or omit** the handwritten `runtime.js`, `numeric.js`, and `jobs.js` in the same directory. They implement dispatch, data and job boundaries, and adapters to reference numeric semantics. The emitter runs at build time; Acorn is a development dependency. Maps describe top-level source forms, not expression-level stacks.

## Policy boundaries

`view-settings` interprets zoom and fullscreen preferences and controls the one-time save warning. Storage reads stay native to avoid inspecting opaque return values. Browser activation, event handling, actual fullscreen changes and teardown remain in `src/os/view-controls.js`.

`audio-sleep-policy` validates snapshot payloads and acknowledgement generations only. `src/os/audio-sleep.js` still owns listener registration, cancellation, timeout, ordering and native IPC. Run `npm run paces -- --module view-controls` and `npm run paces -- --module audio --check sleep` for focused driver checks; these are not physical audio or browser acceptance.
