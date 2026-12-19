# Inspect, build and preview exact applications

`*.app.json` gets native JSON completion/shape validation. This is the **source
manifest**, not the encoded `application.json` runtime bundle.
**Inspect Application Manifest** performs the existing packager's read-only
preflight. **Build Exact Application Package** builds into a fresh generated
directory. **Preview Last Accepted Package** runs the captured bundle with its
frozen runtime in the actual production preview.

## Explicit configuration

```json
{
  "format": 1,
  "packages": [{
    "name": "My application",
    "manifest": "apps/my-app.app.json",
    "manifestBase": "workspace",
    "outputRoot": "build/apps"
  }]
}
```

`name` is the project's label; the application title/version/entry remain the
manifest's data. `manifestBase` is `workspace` or the explicitly selected
`runtime`; `outputRoot` is a canonical workspace-relative parent. Source files
always resolve against the project's `sourceRoot`, never the manifest's parent.
The lisp-wdos configuration uses the runtime's existing ELIZA manifest and its
own source root, preserving sibling VADER paths without copying personal home.

The commands choose configured packages or use an active saved `*.app.json`.
Programmatic callers may supply `{package: "My application"}` or `{file: PATH}`.
Dirty documents require an explicit save/use-saved choice. Opening, refreshing
or viewing a manifest never executes Lisp, builds, downloads, commits or pushes.

## One authoritative preflight

`tools/package-app.mjs` exports `prepareApplication`, the same exact source
preflight its `packageApplication` uses. Inspection validates metadata, argument
encoding, actual listed files/data/notices, entry/init inclusion, duplicate paths,
file/directory collisions and symlinks. It reads only explicitly selected app
files and notices. No VM, macro expansion or arbitrary Lisp evaluation is used.

The JSON schema describes shape/count limits; the core packager remains
authoritative for scalar/UTF-8/byte and filesystem checks. Paths retain case;
`files` is an exact allowlist, never a glob. Notice excerpts and SHA-256 are shown,
with truncation marked. Review original notices and distribution rights yourself:
successful validation cannot grant licensing permission.

## Advisory literal dependencies

The isolated job uses the actual cog-lisp reader on selected `.lisp` bytes.
It reports literal `require`/`load`/`run-file` and selected input-file/image/SFX
targets absent from the allowlist. Known provided `/lib` and image inventory
remain runtime data, not automatic app-source additions. Directory `load`/
`run-file` may select a listed `init.lisp`; `require` stays file-only.

Quoted data/list spines are not call sites. Computed arguments, macro/template
introductions, reader refusals and bounded-scan limits remain visibly unverified.
This is **not** a compiler binding, conditional-reachability or complete dependency
proof; shadowed procedure names can be advisory. No target is ever added
automatically. A build with warnings requires **Build Exact Allowlist** confirmation
or programmatic `allowWarnings: true`. The app may still refuse at runtime.

## Fresh build, receipts and preview

Each job freezes a bounded runtime snapshot, including the authoritative
packager and its two required icons; Host JS and Wasm are fingerprinted together.
The manifest is captured into an owned receipt. Jobs run in external Node24+
with a256MiB JS heap cap and120-second worker deadline; these are trusted host
tools, not a hostile-code sandbox. Tests/benchmarks and packaging refuse overlap.
Cancel sends tree termination, escalates after500ms and has a1500ms cleanup bound.
Runtime file/count/byte limits are the preview snapshot's2048/8MiB/64MiB.

Build repeats preflight and refuses source/runtime changes since inspection.
It verifies the actual resulting bundle against the inspected inventory and
the build's notices. Every build chooses a new `build-<UUID>` directory beneath
`outputRoot`; existing output is never overwritten/deleted. A failed/cancelled
partial output remains for inspection. There is no atomic/crash/concurrent-
writer or publisher-signature guarantee.

The report shows exact source and **complete shipping** inventories with sizes/
SHA-256, runtime fingerprint and notices. Receipts under workspace extension
storage retain manifest/stdout/stderr/result and, for eligible builds, the
captured accepted bundle. Admission reserves bytes against128-run/64MiB storage
bounds; no failed receipt is silently deleted or retried.

Preview uses the accepted receipt, not mutable output, and retains the build's
frozen runtime until the next accepted build/disposal. It then owns an independent
preview snapshot. Reports stay in editor column1 and previews in column2 so
repeated reports do not push the active canvas outside the drawable viewport.
Bundles above the preview's4MiB encoded transport limit may build successfully
but are explicitly unavailable to this preview. There is no debugger, personal
init, native source mount, network or audible backend in production preview.

## Validation and what remains

- `npm run test:packaging`: actual VS Code preflight, fresh output, notices/
  inventory, captured-bundle/frozen-runtime preview and missing-target advisories.
- `npm run test:package-eliza`: stages only the existing exact manifest inputs,
  makes a harmless scratch comment edit, runs the actual compiled EOF smoke,
  packages ELIZA/VADER and reaches real production chat with observed page ticks.
  Original app/init/data and independent fixtures are unchanged; no publishing.
- `npm run test:manifests`: real JSON completion/diagnostics, no build on open.

Separate [publisher configuration/dry-run/live confirmation](publishing.md) is now
available only when explicitly configured. Packaging and local preview never call
the publisher or infer a repository.
Physical browser/OS/input/audio and universal performance certification remain
separate from these scoped real-runtime/webview checks.
