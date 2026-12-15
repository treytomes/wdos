# ZIP automated release gate — passed

No release/publishing or standard-library installation is performed by these
checks. `releaseReady` is an **automated** gate, not native Tauri/UI certification.
The proven runtime is now shipped separately through wdos's optional
`(require 'zip)` entry; it is not automatically loaded at boot.
wdos now owns the runtime, fixtures, test launchers and this gate. Release pins
and bundled test notices live in `tools/zip/release-pins.json` and
`tests/zip/notices/`; no lisp-wdos checkout is required. Pass local archive paths
explicitly; archives themselves are not bundled or copied into this repository.

## Reproduce

```sh
# Pins, members and notices only; no extraction or downloads.
node tools/zip/release-check.mjs --wordnet wordnet.zip --pos /path/to/averaged_perceptron_tagger_eng.zip

# Explicitly fetch the pinned POS archive into a fresh /tmp/opencode cache.
node tools/zip/release-check.mjs --fetch-pos --wordnet wordnet.zip

# Offline regressions, then full compiled extraction/byte comparison.
# The report path must be new; failures remain failures in the report.
node tools/zip/release-check.mjs --run --wordnet wordnet.zip \
  --pos /path/to/averaged_perceptron_tagger_eng.zip --report /path/to/new-report.json
```

The tool checks source/runtime/compiler fingerprints before and after a run,
separate archive SHA-256, required members, WordNet's exact license bytes,
NLTK's bundled license hash and the POS MIT notice/provenance. It never loads
legacy pickle. It records missing/failed archive checks and refuses to mark the
gate ready unless both full archives and all offline regressions pass.

Individual resource checks:

```sh
node tools/zip/run-tests.mjs --extract --compiled --archive wordnet.zip \
  --timeout-ms 600000 --measure
node tools/zip/run-tests.mjs --extract --compiled \
  --archive /path/to/averaged_perceptron_tagger_eng.zip --timeout-ms 600000 --measure
node tools/zip/run-interruption-tests.mjs
```

`ZIP_METRICS` contains elapsed time, sampled baseline/peak RSS and worker cleanup
latency. RSS covers the **whole Node harness**, including fixtures, expected data
and the worker; it is not a codec-only heap bound. The maximum explicit test
budget is ten minutes. Use a process/tool timeout longer than that to allow
failure cleanup and metric emission.

`ZIP_INTERRUPT_METRICS` measures debugger entry and continue/abort completion
in a synthetically paused binary read. It does not certify physical/native UI
latency. Reference ordinary-file-wait Ctrl+C remains unsupported.

## Current evidence

### Extraction improvements

The bounded `/dev/inflate` host codec, geometric Memory/Host buffers and pinned
WordNet importer member selection are implemented. Generic `unzip` still extracts
and CRC-checks all members; selection belongs only to the whole-archive-pinned
importer, not this full-archive release gate.

Native and device-absent portable contract/inventory/payload/extraction suites
pass in both VMs. Selected-member tests refuse missing/duplicate/directory
selections before reservation and still reject unsafe unused entries. Native
session cleanup, pending mid-decode reference/compiled replay, scoped Node disk,
progress and compiled continue/abort tests pass.

Both full pinned import output oracles pass. WordNet's combined extraction takes
about 20 seconds (whole test ~1m20s); a full-member comparison takes ~1m44s for
extraction (whole test ~2m52s), versus the earlier ~7m36s extraction profile.
POS still extracts all members and takes ~18s for extraction (whole test ~2m31s).
These are single runs with some concurrent tests, not isolated codec speed claims.
See the sibling project's `lisp-wdos/nlp/delivery/PERFORMANCE.md` for dataset-import
stage measurements and semantic distinctions.

The pre-move fingerprinted `release-check --run` **passes** with both pinned
archives: `/tmp/opencode/extraction-three-improvements-20261215.json`.
All five regression groups pass; all 19 WordNet entries / 36353991 expanded bytes
and all four POS entries / 5703817 expanded bytes match independent byte oracles.
Source/runtime/compiler/host fingerprints remain unchanged. The automated gate
reports `releaseReady: true`; no publishing or native UI certification occurred.
The fixture-plus-full-archive runs took 126435 ms (~2m6s) for WordNet and 20037 ms
(~20s) for POS. Whole-harness peak RSS was 629080064 and 426766336 bytes,
respectively; these are not isolated codec memory or importer-stage timings.

After removing the lisp-wdos ZIP source tree, its importer still passes both full
pinned output comparisons using `(require 'zip)` from wdos. The moved native and
portable ZIP suites, storage/replay/interrupt gates and guarded local/download
examples also pass. The new source-location-aware full-archive report **passes**
at `/tmp/opencode/wdos-authoritative-zip-20261215.json`: five regression groups,
both complete archive byte comparisons and stable canonical source/host/runtime/
compiler/pin/notice fingerprints; `releaseReady: true`. WordNet's run took
107524 ms and POS 20150 ms, with whole-harness RSS peaks 632438784 and 425680896
bytes. These are validation runs, not isolated codec benchmarks or native UI proof.

### Historical baseline

- Supported-v1 fixtures, byte comparisons, storage/alias guards, progress,
  quiet/narrow views, errors, compiled continue/abort and scoped Node disk tests
  pass. A delayed-file-open test now exercises reference and compiled replay.
- Both pinned archive hashes and required members pass. WordNet has 19 entries,
  36353991 expanded bytes, and the exact recorded license. English POS has 4
  entries and 5703817 expanded bytes; its ZIP has no license notice, so the
  documented bundled MIT provenance is checked separately.
- Full English POS extraction/byte comparison passed in about 111 seconds with
  approximately 501 MiB peak whole-harness RSS. **That run forced 113-byte output
  writes** and is a stress result, not normal-write performance.
- A WordNet run exceeded ten minutes without completing. The same harness
  mistakenly applied forced short writes to its public extraction output paths.
  This has been corrected: small fixtures still force short writes, while full
  real-archive output uses ordinary writes. Corrected English POS extraction
  passes in about 70 seconds, with about 393 MiB peak whole-harness RSS.
  Corrected full WordNet extraction now passes: all 19 entries / 36353991
  expanded bytes match the independent oracle, with 43102400 input bytes read
  across four forward passes. The complete fixture-plus-archive run took
  429555 ms (about 7 min 10 s), with 765747200 bytes (about 730 MiB) peak
  whole-harness RSS. Worker cleanup measured 0 ms at millisecond resolution.
- The desktop `download-unzip.lisp` example passes with a simulated server in both
  evaluators. The reference test preloads project dependencies before the pending
  network datum: cached project `require` inside a replaying loaded program can
  change its syscall chronology. Fresh-reference-VM network startup is not
  certified by this example; compiled desktop remains the production target.

Both full-archive correctness checks and the updated fingerprinted automated
release report pass. Further controlled throughput/memory measurements and
native UI acceptance remain follow-ups; these timings are not a claim of
Linux-unzip-like performance.

Unicode/CP437 archive names are deliberately unsupported in v1; supported
filename-encoding tests cover ASCII both unflagged and UTF-8 flagged. Native
Tauri UI/cancellation and full-archive practical performance remain explicit
release follow-ups.
