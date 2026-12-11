---
name: browser-testing-service-worker
description: Hand-testing the built site on 127.0.0.1 serves stale cached files from the service worker; use a fresh browser profile each run
metadata:
  type: project
---

When testing `dist/` in a local browser at `http://127.0.0.1:<port>/`, the page is a
secure context. So `public/sw.js` registers and serves its precached copies, the seed
`.wasm` files included. Found 2026-12-10, when a rebuilt runtime looked unchanged.

- Without `npm run shell` the cache name doesn't change, so the old files are served
  indefinitely.
- Even after it, the *first* load after a change is still answered by the old worker.

**How to apply:** for a headless check, delete the browser's `--user-data-dir` before
each run, and rebuild with `npm run shell && npm run site` first.

How it was driven (headless Edge over the DevTools protocol, a script in the session
scratchpad):
- Serve `dist/`, then open `index.html?kernel=compiled` (or `kernel=cog`).
- Type by dispatching `keydown` events on `window`, one per character, then `Enter`.
- Read the screen through `globalThis.wdos.text.cell(col, row)` over `text.rows` and
  `text.cols`.
- Edge is `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`.

Cross-origin isolation (2026-12-10): `sw.js` adds COOP/COEP, so a page is
`crossOriginIsolated` only once the worker controls it, from the *second* load on.
The compiled kernel runs in a worker only when isolated. A fresh profile's first
load therefore tests the page-thread kernel, where `/home` reads fail with "no
answer yet". To test the worker path, reload after the first boot (`Page.reload`)
and check `self.crossOriginIsolated` first.

Related: [[committed-artifacts-regenerate]].
