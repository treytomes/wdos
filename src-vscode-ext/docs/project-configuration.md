# Project configuration and execution

Create `wdos.project.json` in a **trusted** local workspace. JSON is data:
loading it never runs an application, test runner, dataset updater or publisher.
The extension ships schema completion and the example
[`../examples/lisp-wdos.project.json`](../examples/lisp-wdos.project.json).
Copy/edit that example yourself; the extension never overwrites personal init
or VS Code settings.

```json
{
  "format": 1,
  "sourceRoot": ".",
  "runtimeRoot": "../wdos",
  "applications": [
    { "name": "ELIZA", "entry": "nlp/eliza", "profile": "interactive" },
    { "name": "Finite test", "entry": "nlp/eliza/example.lisp", "profile": "clean-test" }
  ],
  "testRunners": ["tests/eliza/run-eliza-tests.mjs"],
  "inventory": {
    "code": ["**/*.lisp"],
    "fixtures": ["**/tests/**", "**/*fixtures*"],
    "data": ["**/data/**", "**/*-data.lisp"]
  }
}
```

The source root is workspace-relative and confined to that workspace.
Entries are source-root-relative files or directories with an exact `init.lisp`.
Runners and bundle paths are workspace-relative. Source/entry/runner paths refuse
traversal, URLs and control characters. The explicit native runtime path may be
outside the workspace. Config files are regular JSON, at most
64 KiB; unknown fields, duplicate names and unsupported profiles refuse.
`wdos.projectFile` selects a different workspace-relative configuration filename.

`runtimeRoot` selects an explicit trusted checkout; relative paths resolve from
the workspace, not the entry's folder. Without it, `wdos.runtimeRoot` or the
bundled runtime is used. Project configuration changes restart language tooling,
but never silently discard or replace an existing REPL: explicitly restart it
before using changed roots/settings.
**Reload Project Configuration** provides an explicit refresh if filesystem
notifications are unavailable. It reloads language tooling, not your live REPL.

## Profiles

| Profile | Initialization | Source/storage | Lifetime |
| --- | --- | --- | --- |
| `interactive` | Normal home init/config | Project source root is writable `/home`; `/tmp` is ephemeral | Persistent compiled REPL |
| `clean-test` | No personal init/config | Project source root is read-only `/home`; ephemeral `/tmp` | Fresh authoritative compiled script runner |
| `packaged-application` | No personal init/config | Only decoded bundle files under read-only `/app`; fresh memory `/home` and `/tmp` | Fresh script-entry application host |

Use **wdos: Run Project Application** to choose a declared entry. **Run File**
defaults to interactive; `wdos.executionProfile` can select `clean-test`.
Configured runs use saved files, with an explicit prompt if project documents
are modified. Interactive dependency caching is unchanged: use a fresh run or
explicit REPL restart when that is the intended behavior.

Clean runs accept `args` as `(command-line)` data, never evaluated text. The
selected project root stays mounted even for deeply nested tests; a sibling
`../data-table.lisp` or VADER import does not lose its parent directory.
These runs reuse `src/node/script.mjs`'s 30-second/4-MiB output bounds and exact
stdout/stderr/exit behavior. The VS Code terminal adds its own policy/status
presentation; it is not a binary capture tool. Requested input has no REPL
completion. Ctrl+D sends EOF; Ctrl+C cancels the fresh worker.

Interactive `run-file` remains path-only, so non-empty `args` require clean-test.
Packaged arguments belong to the bundle, not an implicit override.

For a packaged text-host smoke run, declare:

```json
{
  "name": "Packaged smoke",
  "entry": "main.lisp",
  "profile": "packaged-application",
  "bundle": "build/my-app/application.json"
}
```

The `application.json` must already exist, match the configured entry and pass
wdos's authoritative bundle checksum/path/argument validator. It is subject to
the Node host's 4-MiB input-file limit. No packaging, broad project copy or
publishing happens. The script host has no general REPL/debugger and a
30-second deadline. This preserves production startup/storage semantics, **not**
production graphical presentation: use the separate **Preview Packaged Application**
command for the real canvas host.

Run File/Run Project execution surfaces are Node text hosts. They do not claim a canvas
renderer, audible backend, native networking or genuine physical key releases.
Use the separate real Preview for canvas/input and development audio, or an
appropriate browser/Tauri host for native networking and platform qualification.
DAP remains the interactive condition/restart debugger, not a fresh-profile
debugger or a source-step debugger.

## Lazy indexing and coverage

With explicit project configuration, startup inventories up to512 eligible Lisp
paths using metadata only. Opening a document acquires that source and its
literal dependencies. Workspace-wide references/rename materialize the bounded
source index on demand, including fixture/data-classified Lisp files.
Inventory patterns (`*`, `**`, `?`) classify files; they never silently exclude
possible references or cause dataset contents to be loaded at startup.

The parsed host index is bounded to512 files and4MiB per collection. **Each
compiler dependency snapshot still has the unchanged200-file/4MiB limit.**
Hidden/generated/dependency folders retain the existing indexing exclusions.
Oversized, unreadable, too-deep or excess sources mark coverage incomplete;
global reference/rename operations refuse rather than return silently partial
results. Without configuration, the legacy200-file index remains available.

The status bar shows parsed/catalogued counts and coverage. **Show Project and
Runtime Status** reports roots, named entries, runner/inventory declarations,
execution policy, host capabilities, runtime fingerprint and index limits.
Declarations of test runners are inventory only; Test Explorer is phase3.

The language server currently selects the first workspace project's configuration.
MCP provides separate project-aware servers for workspace folders. Full
multi-runtime/multi-project LSP routing remains future work.
