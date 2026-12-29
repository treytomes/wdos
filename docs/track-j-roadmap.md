# WDOS Track J release roadmap

Direction agreed 2026-12-29. [Track J #9](https://github.com/treytomes/wdos/issues/9) indexes the migration. Issue records own behavior contracts and delivery status. These are planning targets, not tags, deadlines or release approvals.

## Release sequence

- **v0.1.3 — Applications first.** Preserve the metadata-only directory listing and desktop changes from #68–#70. Do not mix Platform work into that release.
- **v0.1.4 — Lisp Host Foundation (current MVP).** Deliver one end-to-end Lisp-authored host component: the default-console batch codec [#17](https://github.com/treytomes/wdos/issues/17). A developer can regenerate and check it from a clean checkout; users retain the existing console behavior and transport. See the [build instructions](host-console-codec.md).
- **v0.1.5 — Low-risk host modules and compiler refinements.** Select small independently testable policies after reviewing ownership, call sites and placement (#10, #11, #13–#16, #19).
- **v0.1.6 — Startup, storage and platform services.** Migrate bounded responsibilities under #19 without moving trusted enforcement, changing synchronous activation or regressing directory listing.
- **v0.2.0 — Broader Lisp-host architecture milestone.** Review remaining ownership, bootstrap exceptions, performance and evidence (#20–#23). Not a promise to eliminate every handwritten file by this version.

Later targets can change as measurements, application requirements and release decisions evolve. Keep performance research parallel to incremental releases. Near-handwritten JavaScript performance is an objective, not a prerequisite for v0.1.4. Hot display/input loops remain gated separately.

## v0.1.4 scope and evidence

1. **Reproducible build.** Ship the codec source, emitter, build-only dependencies, explicit runtime support, public adapter, generated JavaScript and map. Rebuild without a recovery archive or external checkout. Reject drift in either artifact without rewriting it. Check cache, site and package contents.
2. **Compatibility.** Compare against an independent original. Preserve packet bytes and ownership, 3,072-byte batch and 3,068-byte deferred limits, refusal order, input ownership and explicit synchronous controls. The 100-cell drawing check must keep two bounded batches and zero per-cell control calls. Keep #70 listing tests passing.
3. **Verification.** Run focused checks, then `npm run verify` on the exact candidate. Record any failures and skips. Document whole-project before/after line coverage including untested files against the 80% target; it is reporting, not a substitute for testing. Run separately approved browser and desktop checks in disposable storage. Record revision, environment and checker.
4. **Performance.** Compare both one-cell and full-batch encode/decode against handwritten and previous generated code. Preserve output and checksums; report regressions and distinguish synthetic timing from application responsiveness. Keep mixed-result method-lookup experiments out of the MVP.
5. **Delivery.** Recheck the release base with Applications, review the final diff, regenerate cached artifacts if the base changes and repeat affected checks. Verify required merge-SHA SDD checks and applicable platform workflows, then obtain explicit release approval. Leave issue completion to the owner.

## Manual smoke procedure (not a test result)

In disposable browser and desktop profiles, boot the intended build, draw and flush a multirow console screen, run `ls` on a directory containing a large file, open and quit EDIT, interrupt a waiting `more` pager, then enter another command. Check for intact output, usable input, cleared pager status and no spurious errors. In the browser also reload the installed shell offline and confirm the codec and runtime load. Record pass/fail separately per platform. Keep personal storage and existing running sessions untouched.

A failed gate calls for isolation or a narrower release, not a weakened assertion. The remaining host modules, a full dialect expansion and speculative loop rewrites are outside this MVP.
