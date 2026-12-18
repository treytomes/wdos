# Configured Test Explorer suites

Phase3 begins with explicit suite-level discovery and selected execution.
Add `testSuites` to `wdos.project.json`; `testRunners` remains an inventory,
not automatic execution permission. Opening or refreshing the project never
imports a runner, regenerates fixtures or executes Lisp.

```json
{
  "format": 1,
  "testSuites": [
    {
      "name": "Lemma compiled",
      "runner": "dev/nlp/lemma/run-tests.mjs",
      "args": ["--compiled"],
      "vm": "compiled",
      "files": ["nlp/lemma/tests/lemma-tests.lisp"],
      "timeoutMs": 120000
    }
  ]
}
```

The suite appears in VS Code's Testing view. Run it individually, select multiple
suites or use Run All; excluded suites do not execute. **Refresh Configured Test
Suites** reloads project data. **Run Configured Test Suites** runs all configured
suites; callers may pass an array of exact names. **Cancel Configured Test Suites**
cancels the active request, including queued work. No silent retries occur.

## Runner and evaluator policy

Each execution starts a new external Node.js24+ process with the configured
runner/arguments, workspace cwd and explicit `WDOS_ROOT`. Arguments are data,
never shell commands. This is **trusted host code**, not a read-only Lisp VM
or hostile-code sandbox: runners retain their own staging, filesystem and
capability policies. Personal initialization is not added by the extension.
Inspect a runner before configuring it; trust the workspace before running.

Use `compiled`/`reference` only with a runner's documented selection flags.
The extension never invents flags or replaces independent fixtures. Where a
runner always exercises both, use `mixed`; its labeled Compiled/Reference output
is preserved separately as evidence in the artifact, not promoted to independent
per-VM pass verdicts. Unlabeled output remains output. `host` denotes host-only
validation. A successful runner exit certifies only that configured invocation.
An explicit `unsupportedReason` declares a known host limitation: that entry is
skipped with its reason and never launches a runner or becomes a passing test.
The companion config uses this for Expert's reference CLI case, because the
retained runner supports CLI only in the compiled host. This is declared policy,
not a speculative capability probe during discovery.

The [lisp-wdos example](../examples/lisp-wdos.project.json) includes ELIZA,
VADER, lemma/POS, delivery and selected Expert suites using their existing
maintainer runners. Full ELIZA is expensive; prefer explicitly selected suites.
There is no speculative per-assertion source scan or generic test-framework
replacement. Suite-level failures attach a contained source/stack location
when the runner provides one; otherwise the retained output is authoritative.

## Bounds and evidence

One expensive runner executes at a time per extension activation; a second
concurrent test request refuses rather than overlapping it. Queue capacity128.
Timeout defaults to120 seconds, explicitly configurable from1 second to1 hour.
Cancellation/timeout sends tree termination, then force-kills after500ms;
cleanup has a1500ms deadline. Cancellation is reported as skipped with an explicit
cancelled record, never a passing test or unsupported-host claim.

Each run retains `stdout.txt`, `stderr.txt` and `result.json` under VS Code's
workspace extension storage (`test-runs/<workspace-hash>/run-*`). Output is
bounded to4MiB combined. Records include actual status/signal, wall time,
runner/args, declared evaluator, runtime fingerprint and SHA-256 of the runner
plus explicitly listed files. Listed hash inputs are at most256 paths/16MiB.
These hashes are **not** a claim that all dynamic imports or fixture data were
captured; list relevant inputs explicitly. Source/runtime drift fails the run.
Checkout fingerprints identify the committed Wasm pair; packaged runtimes also
validate their full runtime manifest.

Retained artifacts have128-run/64MiB admission bounds. Nothing is silently
deleted: archive/remove old artifacts explicitly if admission refuses. Failed
experiments survive subsequent runs. **Show Configured Test Run Records**
returns the latest bounded record catalogue for integrations; Testing output
shows the artifact path and runtime fingerprint.

## Validation and remaining phase3 work

`npm run test:explorer` uses a fresh VS Code profile independently of the older
combined language/PTY/DAP suite. It checks discovery without execution, selected
mixed/compiled invocations, failure locations, retained artifacts and cancellation.
Headless tests cover serialization, queued cancellation, timeout and output bounds.

Separate [controlled benchmark actions](benchmarks.md) now share the bounded
execution queue and retain workload/memory/structural evidence. They never run
as part of Test Explorer Run All. Deeper runner-supported discovery and broader
real-suite acceptance remain separate work.
Wall time here is process-adapter wall time, not a VM-only benchmark, memory
measurement or general performance/native-certification claim.

Actual retained-runner acceptance has passed lemma and focused Expert names in
both VMs, VADER's original/trace goldens, POS and delivery in both VMs. A full
ELIZA run returned successful suite/CLI/console/image summaries but the extension
correctly retained it as **failed** when runtime/input hashes changed during its
roughly207-second execution. It does not count as stable-input acceptance. A
separate runtime-only snapshot run correctly failed when selected ELIZA source/
docs changed. Both failed artifacts remain intact. A new explicit runtime-and-
selected-source snapshot then passed the full retained runner in202 seconds,
closing this practical adapter acceptance without weakening drift detection.

`npm run test:eliza` is an explicit acceptance tool that makes a bounded runtime
and selected-source snapshot before executing the retained runner. It includes
the six required headless runtime helpers, ELIZA/VADER code/data/docs and ELIZA
host fixtures, not personal init, images, installed datasets, hidden files or
historical PDFs. Runtime copy:2048 files/8MiB per file/64MiB total; selected source
hash/copy:256 files/16MiB under the same per-file read limit. Both manifests
verify before execution, and original sources are not modified. Every new run
retains its own stage/metadata/output; no previous failed experiment is removed
or automatically retried. `--project-root`/`--runtime-root` select explicit roots.
