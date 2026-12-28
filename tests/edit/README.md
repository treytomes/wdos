# EDIT test plan

Migration contract and current evidence:
[#25](https://github.com/treytomes/wdos/issues/25).
The 11 runtime files load from packaged `/usr/util/edit`; test helpers live
in this confined directory and are not shipped. The retained host fixture is
`runner.mjs`, invoked through the typed `tools/edit/run-tests.mjs` CLI boundary.
No original assertion/workload was removed. Current finite baseline: 503/503
per VM and CLI. The original host baseline failed after 11 groups at the
159-versus-79 syntax-repair assertion; later groups were unrun. Historical
host-pass claims below must not be substituted for current delivery evidence.

There are45 shell checks,85 file/lifecycle,79 editing/navigation and79
search/presentation checks plus124 workspace,61 scale and30 syntax-scale checks
(503 total), run in both actual evaluators and the compiled CLI. Fifteen compiled-host groups run through
`node tools/edit/run-tests.mjs --suite host --vm compiled` from the wdos root.
No tests access the real OS clipboard or automatically launch Tauri.

## Layers

1. **Lisp models, both actual evaluators:** document limits, workspace commands,
   undo/saved checkpoints, search/overwrite, generations and cancellation.
2. **File/clipboard failure fixtures:** copied/injected backends, strict raw-byte
   comparisons, conflict/write/close refusal, stale completion and no partial
   model replacement. Never the real OS clipboard.
3. **Compiled production host:** actual console-ui/input/worker, menus/dialogs,
   native targets, cell damage, resize/focus/Continue/Abort and repeated cleanup.
4. **User-operated Tauri:** exact build/profile, fresh mounted files, physical
   keys/pointer and consented clipboard/IME cases. Record failures and untested
   variants separately.

The interactive application is compiled-only. Reference model passes do not
claim that its bounded replay evaluator can run the full editor UI.

## Entries

- `tests.lisp` runs finite model suites through the compiled CLI:
  `node bin/wdos.mjs --timeout 120000 tests/edit/tests.lisp` from the wdos root.
- `node tools/edit/run-tests.mjs` accepts `--vm compiled|reference` and
  `--suite model|files|editing|search|workspace|scale|syntax-scale|host|packaging`; `host` is compiled-only.
  `model` runs all503 finite checks; `files` isolates85, `editing`79, `search`79,
  `workspace`124, `scale`61 and `syntax-scale`30.
  `--check text` filters group labels by literal case-insensitive substring;
  no matching groups fails.
- No arguments will run supported finite suites in both VMs plus compiled-host
  checks. Unsupported combinations and unmatched test filters must fail visibly.
- Non-zero exit means failure. List tested evaluator/host and check counts.
  No pass based merely on a rendered prompt marker or source-string match.
- `npm run paces -- --module edit` runs the registered headless migration module,
  including finite suites, actual packaged-host groups and CLI confinement.
  Invalid/unmatched arguments fail; packaging alone does not certify UI execution.
- Extension text-host tests allow 120s for explicit cold source loading through
  the existing request timeout argument, not changed VM/host production budgets.
  They are headless checks, not native preview/Tauri qualification.
- Fixtures use fresh `/tmp`/memory roots; existing files must not be overwritten.
  A browser fixture must use an isolated origin and explicit disposal.

## First regression

The compiled-host suite reproduces incomplete repaint in the existing workbench,
then observes EDIT's completed document/modal renders and compares every owned
cell/glyph/color (except a test-only completion marker). Native recovery retains
text/modal state; the application forces full owned damage only on recovery.
Routine typing repairs a single79-cell document row at80x25, not the viewport.
Abort preserves inspectable text and restores the caller's input/screen.
Physical Tauri confirmation remains separate.

The startup/menu fixture checks small/large grids, observes every real write at
a heading cell while opening/switching menus, and rejects intermediate blanks.
Caret-only movement must not rewrite headings. It reports cold-load,
construction, first-paint and warmed-launch wall times separately; no absolute
Tauri latency or physical flicker acceptance is inferred.

## Phase 2 coverage

Lisp tests use fresh VFS files and explicitly restored injected service faults:
UTF-8/BOM/all three EOL conventions, no final newline, malformed/oversized Open,
backups/conflicts/destination appearance, partial writes, close refusal,
Save/Discard/Cancel/Close/Save All, stale picker/native identities, late reads,
captured saved revisions and generation replacement.

Compiled-host tests additionally operate production file dialogs with native
windowed replacement packets, verify saved/backup bytes, cancel overwrites,
refuse external edits, perform Save As, choose dirty-action controls and confirm
mixed normalization. Abort while an unissued mixed-save confirmation is open
clears its pending job without changing the file. None of these fixtures accesses
the real OS clipboard or a personal/native mounted home.

## Phase 3 coverage

Both VMs exercise native/key-only INS/OVR, no separator consumption, multiline
insertion, selected replacement, four-cell tabs/block indentation, history
grouping/branch invalidation/saved checkpoints, validated Go To Line, generation
changes and pointer drag/edge-scroll/recovery. Restored Lisp clipboard mocks test
Copy/Cut acceptance/refusal, selection/mutation changes, empty input, overflow,
single-line overwrite and native/API separation.

Compiled-host fixtures use an injected memory-only clipboard through the real
provider/worker. Continue joins exactly one pending read; Abort leaves document
data and clears the pending charge. A separate64K document fixture checks window
movement, full-range selection, insertion refusal versus accepted overwrite,
and non-BMP retention despite the CP437 fallback. These are runtime/recorder
observations, not physical clipboard/IME/GPU qualification or latency claims.

## Phase 4 coverage

Both VMs cover forwards/backwards/wrap, overlapping literal matches, case and
Unicode letter/digit/underscore whole-word boundaries; Replace next/all,
non-overlap, one undo, scalar/line refusal and no-change preservation; staged
cancel/stale-generation/mutation/selection cases; tab/source/history preservation
and incremental lexical cache equivalence to a fresh parser. Dense overlap
instrumentation verifies bounded linear gap reads.

The compiled host drives production native Find/Replace fields, case/word menu
options, replacement-scope controls and cancellation. Continue retains the
replacement modal. Tab markers and syntax downstream repair are observed in real
native text-plane cells, with no console clears. Existing heading-final-cell and
document/modal recovery groups still run. This is not physical Tauri/IME/flicker
acceptance.

## Phase 5 coverage

Both VMs cover nine-document/four-pane limits, native token rotation, shared
buffer/history and independent caret/selection/viewport, grouped edit and
Undo/Redo offset mapping, non-overlapping layout and minimum-size recovery,
pane painting without altering the active editor, ordered document selection,
strict Open/format/refusal, close redirection, staged Close All cancellation,
Save All conflict/cancel, inactive save completion and stale clipboard/modal jobs.

Compiled-host workspace groups drive the real native text/worker/UI path:
switching documents, shared/different-document panes, zero unrelated-pane writes,
outside drag release, four-pane shrink/Close Pane recovery, full cell/color
Continue repair and all-document Abort results. A second group selects among nine
documents and exercises ordered Close All with cancel, Save As and Discard.
These fixtures use only isolated memory/VFS data and never the OS clipboard.

## Phase 6 initial coverage

`scale.lisp` covers forbidden full-text materialization during normal application
edit/navigation/paint,750-scalar native windows, range-only selections, scalar/
4096-line refusal with unchanged buffer/history/selection, both history caps,
and data-preserving injected constructor/painter failures. The reference runner
reduces fixture size to2048 scalars and40 history edits, not the VM's time budget
or application limits. Compiled/CLI use65536 scalars and140 edits. Equal check
counts must not be mistaken for equal maximum-scale evidence.

The compiled maximum-aggregate fixture holds nine65536-scalar documents/four
panes, including4096 lines and65536 tabs. It instruments the real Lisp range/
materialization helpers and production text-plane writes: zero ordinary full
copies, one explicit cleanup copy,79 document-cell writes for an equal-length
edit and zero unrelated-pane writes. It reports Node wall times without a
physical latency SLA. Abort retains every buffer and clears pending ownership.
Unrelated staged panes skip render preparation as well as cell writes.

These tests do not measure RSS, actual OOM/crash behavior, filesystem durability,
physical keyboard/clipboard/IME/Tauri delivery, or worst-case syntax propagation
latency. Those remain separate Phase 6 work and release gates.

## Phase 6 syntax and physical-preparation follow-up

The syntax-scale suite uses4096 lines/65536 scalars and a65536-scalar physical
line in compiled/CLI. Reference uses64 lines/2048 scalars without budget changes.
State propagation and Undo reparse the changed tail; local edits rejoin after
one row, retaining unchanged checkpoint identity. Results match freshly rebuilt
oracles. Stable cache queries do not parse again, and lexical chunks including
prefix remain<=4098 scalars. Long-line repair copies one complete64K physical
row into the syntax cache; it does not call the general full-text materializer.

The compiled syntax host measures real first paint, state-change repair, Undo
and local rejoin. A4096-line propagation repairs1738 visible cells, not4096
console rows; a local rejoin repairs79 cells. A64K-line change remains one-row
painting but pays whole-row lexical analysis. Instrumented parse counts are
verified after Abort; neither path clears the console. Timings are Node fixture
observations, not Tauri latency/RSS guarantees.

Quiet small/maximum memory context constructors are tested for user preparation.
The actual physical steps/results are in [the acceptance card](../docs/phase6-acceptance.md).
They remain unrun; no OS clipboard, native file edits or Tauri launch was automated.

The dirty Close/file fixture waits for completed Close chrome, absence of the
modal and the Host's actual application frame wait before issuing F2. An empty
native context (or even final cells) alone can precede completion of the old
already-read input batch; the application correctly discards that old tail.
This semantic readiness guard uses no added sleep, retry command or invented read.
The workspace recovery fixture likewise waits for the resized bar's old caption
to be erased and for the actual frame wait before capturing pre-Continue cells.
Final validation passes all15 host groups and503 checks in each VM/compiled CLI.
