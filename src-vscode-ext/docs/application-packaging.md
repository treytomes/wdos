# Standalone application manifests

Phase4 starts with native JSON completion/shape validation for `*.app.json`.
The schema matches the existing source manifest used by
`tools/package-app.mjs`: `format`, `name`, `version`, `entry`, `args`, exact
`files`, and `notices`. It does **not** apply to the encoded `application.json`
runtime bundle or arbitrary JSON documents.

Manifest paths preserve case and are canonical source-root-relative names,
never globs. Include each required library/data file explicitly; notices are
separate attribution inputs. Entry is a listed file or a directory whose exact
`init.lisp` is listed. Opening a manifest only supplies JSON tooling: it never
executes Lisp, expands an allowlist, copies a home directory, builds, publishes,
commits, pushes or accesses the network.

The schema describes metadata/path shape and count limits. The existing
packager remains authoritative for UTF-8/scalar/argument-byte limits, actual
source presence, symlink refusal, file/directory collisions, notices and output
creation. A valid JSON shape is **not** an approval to distribute an application.
Review source/data/license rights before any explicit packaging or publication.

For now, use the documented existing packager CLI from
`docs/manual/15-standalone-applications.md`. It builds only into a new directory;
existing directories are never replaced. The existing **Preview Packaged
Application** command can inspect an already-built exact bundle.

Extension actions for manifest semantic inspection, missing literal dependencies,
fresh packaging, shipping inventory and explicit publisher dry-run/live
confirmation remain pending. No publisher or packaging command has been silently
added to project startup.

`npm run test:manifests` verifies the actual VS Code JSON completion/diagnostic
provider in a fresh profile and confirms that no application bundle is created.
Headless tests compare path/count shape with the core application-data validators.
