# Developing this checkout with the wdos extension

Install the current `src-vscode-ext/wdos.vsix` in VS Code and reload the window:

```sh
code --install-extension src-vscode-ext/wdos.vsix
```

The workspace recommends `treytomes.wdos`; recommendations do not install it
automatically. Use Node.js24+ on PATH or set your local `wdos.nodePath`.
Trust the workspace before executing Lisp or compiler macros. Disable any old
extension that also claims `.lisp` if needed; this project does not change global
extension settings.

## Configuration and commands

`wdos.project.json` selects this checkout as both runtime and source root.
The explicit config enables a metadata-first512-file source catalogue; compiler
snapshots remain200 files/4MiB. Code, fixture and data patterns classify source,
not permission or packaging allowlists. Standard-library imports inside this
checkout use editable source overlays.

- **Show Project and Runtime Status** displays roots, fingerprint, capabilities
  and coverage.
- **Reload Project Configuration** refreshes language tools if notifications
  are unavailable (for example, system inotify exhaustion). It does not discard
  a live REPL.
- **Run Project Application** offers the CLI arguments/input demos and a finite
  seeded-audio summary that does not require an audio device.
- **Run File** defaults to `clean-test`: fresh VM, read-only project source at
  `/home`, ephemeral `/tmp`, no personal initialization. Input demo requests a
  line; Ctrl+D sends EOF and Ctrl+C cancels.
- **Start REPL** and **Send Selection or Form to REPL** remain explicit
  interactive operations. Their `/home` mount is writable; keep backups.

Run File is a Node text host. **Run in wdos Preview** provides the real canvas and
input owner with the compiled worker in external Node, fresh read-only source
and explicit audio activation. Use it for console UI/graphics; Tauri-specific
networking and physical/native acceptance remain separate. No dataset update or
publishing runs on opening this workspace.

## Tasks

VS Code's **Run Task** offers extension tests, CLI checks, typecheck and VSIX
packaging using the existing npm scripts. None runs automatically. The build
checks the compiler seed; after compiler-source changes, follow `AGENTS.md` to
rebuild it first. Generated extension runtime/manual/dist directories and the
VS Code test installation are excluded from ordinary workspace watchers.

See [extension project configuration](../src-vscode-ext/docs/project-configuration.md)
for profile semantics, limits, additional entries and exact-bundle text smoke
runs. Changes to runtime/project settings require an explicit REPL restart.
