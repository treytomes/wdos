# EDIT source migration

Issue [#25](https://github.com/treytomes/wdos/issues/25) is the accepted contract.
The original owner acceptance on 2026-12-22 covered contract SHA-256
`66acd83bc569110e59ba48fd1750f8e2b8c06c73465b53dcfccc30e6963e5525`.
The [accepted source-removal amendment](https://github.com/treytomes/wdos/issues/25#issuecomment-7981282440)
supersedes that revision. The complete amended contract SHA-256 is
`81d7e83e241ef4120194922b72a46f0bbe9ea3094af86c0992f558de279ea061`.
All removal and launcher gates in #25 still apply. This document records
provenance, not completion or authorization to bypass those gates.

The original source was the working tree of `lisp-wdos/util/edit`, captured on
2026-12-22, including uncommitted EDIT work. Repository HEAD at capture was
`81483945e58bb0147660b557dd04d9c04cfcdef7`; it does not identify all captured bytes.
The canonical 28-file manifest is `tests/edit/source-manifest.json`, SHA-256
`d703f9eed4af739d24c3b7e3b41b3e876bc8f510d5e8c23c0c38a24a8a4a883d`.

| Source relative path | Destination |
| --- | --- |
| `init.lisp`, `help.lisp`, `app/`, `model/` | `usr/util/edit/` (11 byte-identical Lisp files at migration) |
| `README.md` | `docs/edit/source-readme.md` (historical; current shipped README is concise) |
| `TODO.md` | `docs/edit/roadmap.md` (historical roadmap) |
| `docs/*.md` | `docs/edit/` |
| `tests.lisp`, `tests/*.lisp`, `tests/README.md` | `tests/edit/` |
| `dev/physical-context.lisp` | `tests/edit/physical-context.lisp` |
| `dev/run-tests.mjs` | `tests/edit/runner.mjs`, invoked through `tools/edit/run-tests.mjs` |

The retained host fixture remains next to its tests, behind a typed tools CLI
boundary; no typecheck suppression is added. Import paths and seeding now use
packaged `/usr/util/edit` plus a confined test directory. Existing assertions
and reference workload distinctions are retained; no JavaScript editor model
is introduced.

Only 12 files (11 Lisp files plus README) enter `COG_UTILITIES`. Test helpers,
docs and runners are not shipped utility files. Packaging checks hash all runtime
files, assert the exact inventory and inspect production page/preview routing.
`node tools/edit/packaging.mjs --artifacts` additionally compares generated
site and extension bytes after their builds.

The original source and personal `lisp-wdos/init.lisp` are untouched.
Physical qualification and publication are separate gates, not authorized by
copying source or passing injected-host checks. Current delivery evidence and
blockers belong in dated comments on #25.

## #67 reviewed replacement procedure

The original manifest, history, backups and removal gates stay intact. The
[accepted #67 exception](https://github.com/treytomes/wdos/issues/67#issuecomment-8156108940)
permits only necessary runtime changes for named launch, File mnemonics and
source colors. `tests/edit/replacements.json` maps each changed Lisp path and
original SHA-256 to an exact destination, byte count and SHA-256. The verifier
pins both ledgers and the six-path exception set. Five other runtime Lisp files
must still match the original manifest. The concise shipped README is not the
historical source README.

Before release an independent reviewer must compare every replacement diff
against the original, check the exact membership and both pins, and record the
result. Run the packaging verifier with `--artifacts` and inspect the actual
VSIX `extension/runtime/` against source and site, including the startup seed,
all twelve EDIT files and every changed shipped library. Neither a new hash
nor a passing source check substitutes for that review or for native UAT.
