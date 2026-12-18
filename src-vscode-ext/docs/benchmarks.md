# Controlled benchmark actions

**Run Configured Benchmark** selects one explicit `benchmarks` entry from
`wdos.project.json`. Programmatic callers may pass an array of exact names.
Benchmarks share the suite execution queue and cancellation controls, but are
**never** included in Test Explorer's Run All. Opening files or showing retained
reports performs no computation. No automatic repeats or comparisons occur.

Each entry has the same `name`, `runner`, `args`, `vm`, `files` and `timeoutMs`
policy as a configured suite, plus required `workload` and `methodology` text.
Names, workload descriptions and measurement scopes are project data, not
ELIZA/Expert-specific launch code.

```json
{
  "name": "Controlled phase example",
  "runner": "dev/benchmark.mjs",
  "args": ["--workload", "small"],
  "vm": "compiled",
  "workload": "small; one explicit invocation",
  "methodology": "Existing controlled runner; one fresh VM/sample; no automatic comparison",
  "measurements": [{
    "name": "Phase time",
    "kind": "number",
    "prefix": "PHASE_MS ",
    "unit": "ms",
    "scope": "Runner-reported monotonic phase clock, not adapter wall time"
  }]
}
```

## Original evidence and copied snapshots

Runners retain their own output/evidence and validation policies. The optional
`report` object names an **explicit absolute root**, a literal generated-directory
prefix and1..64 relative files to capture. For example:

```json
{
  "report": {
    "root": "/tmp/opencode",
    "directoryPrefix": "expert-benchmark-",
    "files": ["metadata.json", "results.json", "compiled-backward-8.stdout"]
  }
}
```

The runner's stdout/stderr must identify exactly one direct generated child of
that root. Missing/ambiguous directories, traversal and symlinks refuse. No
arbitrary printed path is followed, no recursive report inventory is inferred,
and original evidence is never removed. Report files are copied as bounded
`report-N.txt` snapshots into the run artifact and SHA-256 hashed.
Snapshots stay unchanged even if the original report later changes.

Copied reports have a4MiB aggregate limit, separate from4MiB process output.
The existing128-run/64MiB artifact budget reserves report capacity before a run.
Failed/cancelled runs preserve available output and partial report evidence.
Unissued queued cancellation performs no experiment.

## Measurements are evidence, not interpretations

Each measurement declares its `name`, `kind`, `unit`, `scope` and source:
`stdout`, `stderr`, or `report:<explicit-listed-file>`.

- `number`: a finite nonnegative decimal after a literal line prefix.
- `json-field`: a finite nonnegative numeric field from a complete JSON object
  line; name it using `field`.
- `text`: at most2048 characters of raw labeled evidence, such as an existing
  structural counter alist. It is not a new estimate or counter implementation.

`prefix` accepts literal text or up to8 literal alternatives; the longest
matching prefix wins. It is never an arbitrary regex. This can explicitly
accommodate the existing runner's `> ` REPL markers without scanning user output
for evaluator state. Up to32 descriptors and128 values/descriptor are retained.
Missing/invalid requested measurements are visible and fail an otherwise
successful benchmark invocation; no zero or successful sample is invented.

**Show Retained Benchmark Report** displays a plain-text snapshot with outcome,
workload, declared evaluator, methodology, runtime fingerprint, adapter wall time,
runner-reported values/scopes, artifact/report paths and input/report hashes.
It does not reread live sources, rescore results or run inference.

## Existing lisp-wdos workloads

The example and companion project configure the existing Expert backward-8
runner separately for compiled/reference and the compiled rete-8 structural
profile. The adapter leaves their independent expectations, frozen family hashes,
engine validation and original evidence intact.

Backward-8 phase values are emitted in cold setup / cold query / warm query
order. Child high-water RSS includes host/worker/compilation; it is **not Lisp
allocation**. The structural profile counts targeted public comparisons/hash
API calls, **not all VM-internal operations**. Instrumented wall/RSS is **not**
query latency. One sample per invocation is not a distribution or universal
performance claim, and the extension draws no cross-evaluator conclusion.

The actual three invocations have passed through the adapter; their values are
retained with their runtime/source context rather than promoted to a permanent
speed claim. Other workloads and broader native certification remain separate.
