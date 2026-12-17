# 15. Standalone application pages

You can ship a static wdos page that starts one Lisp application directly,
without the general REPL, disk chooser, session-image buttons or your personal
`/home`. This is application packaging, not an image of your working session.

## Package ELIZA

The source checkout supplies an explicit
[ELIZA manifest](../applications/eliza.app.json). It selects the initializer,
core, chat/panel, trace and profiles, plus sibling VADER code and lexicons.
The default `init.lisp` configuration is unchanged: ORIGINAL, chat, VADER,
statistics and tracing remain enabled.

From the **wdos checkout**, with lisp-wdos beside it:

```sh
npm run atlas
node tools/package-app.mjs \
  --source ../lisp-wdos \
  --manifest docs/applications/eliza.app.json \
  --out app-dist/eliza-0.1.0
```

The output directory must not already exist. The packager never deletes or
overwrites an existing directory, and never edits application source.
Choose a new output directory for another build. `app-dist/` is generated,
not committed.

Serve that directory over **HTTPS or localhost**, not `file://`:

```sh
python3 -m http.server 3001 --directory app-dist/eliza-0.1.0
```

Open `http://localhost:3001/`. On a host without isolation headers, the first
visit installs the application-specific service worker and reloads once.
The cached page, runtime, standard libraries and selected app files then work
offline. Initial loading still requires a compatible browser and access to the
server; a blocked service worker can prevent isolation on a headerless host.
Uploading this output directory to a static host is a separate publishing step.

During startup, a Linux-style scrolling boot log reports worker isolation,
resource downloads, application checksum verification and worker launch.
An activity cursor remains visible while the application initializes its own
modules and data; this phase has no invented percentage or completion estimate.
The log disappears when application input or presentation begins. Startup errors
leave it visible with a failure message and Restart. The bounded log contains
host startup diagnostics only, never conversation text.

## What the page runs

The compiled worker's **script entry**, not keyboard injection at a REPL, runs
`/app/nlp/eliza` and selects its exact `init.lisp`. Ordinary `run-file`,
relative `require` and `main-module?` semantics are preserved. Sibling VADER
lexicons remain at the matching relative paths.

The app gets the existing console, keyboard/input and frame services.
`/dev/stdin`, `/dev/stdout` and `/dev/stderr` are directional aliases of its
own terminal. There is no wdos startup banner or implicit result printing.
Application output is not scanned or filtered.

The guest can read packaged files under **`/app`**, but not modify them.
**`/home` and `/tmp` are fresh memory storage**. Personal `init.lisp`,
`.wdos.json`, mounted disks, OPFS and session images are not imported. Reloading
or restarting loses the conversation and other temporary application state.
The initial application host supplies no persistent database, native bridge,
network device or audible backend; an application requiring those needs a
separately designed host.

The host's reserved chords remain private; there is **no Host+S session Save
action**. Ordinary application shortcuts are still input. Packaging does not
add IME or paste handling that the application's input model has not implemented.
Browsers may reserve application chords such as Ctrl+N/Ctrl+L; ELIZA also offers
`/new`, `/clear` and `/why` commands, so do not rely on those chords reaching the page.

When the application returns, the page offers **Restart application**, not a
REPL. Unhandled errors also end the run, without entering a debugger. The
About/licenses page is available while loading and after completion; it is
hidden during normal application UI so it does not cover the screen.

## Package another application

Create a JSON manifest:

```json
{
  "format": 1,
  "name": "My application",
  "version": "1.0.0",
  "entry": "my-app",
  "args": [],
  "files": ["my-app/init.lisp", "my-app/core.lisp", "my-app/data.txt"],
  "notices": ["my-app/LICENSE.txt"]
}
```

`entry` is a listed file or a directory whose exact `init.lisp` is listed.
`args` are strings supplied as `(command-line)` data, never evaluated source.
`files` is an **exact allowlist**, not a glob or automatic dependency scan:
include every required module and data file, preserving relative paths.
`notices` copies attribution/license documents into the About page. Unknown
manifest fields are rejected.

Source paths must be canonical relative names, at most240 UTF-8 bytes, with no
hidden components, `.`/`..`, NUL, backslashes, URLs or symlinks—even internal
symlinks. There are at most512 app files,4MiB per file,16MiB total selected
source/notices,128 arguments and64KiB encoded entry/argument data.
All sources are validated before creating the new output directory.
Files have size/SHA-256 checks on browser loading; these detect corruption,
not a publisher signature.

The bundle contains source/data and the wdos runtime/compiler. It is **not
encrypted, DRM, an operating-system sandbox or a hostile-code VM guarantee**.
No public REPL is a UI/launch policy, not removal of Lisp's capabilities from
trusted application code. Never package secrets. The packager cannot grant
distribution rights: review first-party licensing, copied notices and third-party
data terms before publishing. The ELIZA manifest includes VADER's MIT notice
and ELIZA/DOCTOR provenance.
