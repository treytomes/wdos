# TODO — the desktop shell, and the installed web app

wdos runs in two shells: the browser, installed or not, as a PWA; and a desktop
window, through Tauri v2. Both run the same `dist/` and the same compiled
runtime, and the desktop adds a native host for the computer's own files and
network. What exists, the scaffold, the bridge and the mounts it serves, is in
[DONE.md](DONE.md), "The desktop shell". This file is what is still open.

Suggested order: section 1, then 2, then section 3's file associations together
with section 6's file handlers, since they are one feature in each shell.

## Goals and constraints

- **Zero bundler, one `dist/`.** Tauri's `frontendDist` is `../dist`, built by
  `npm run site`, and `withGlobalTauri: true` keeps `public/` and `src/` plain
  ES modules.
- **One Rust crate.** `src-tauri/` is the only Rust in the repository since E9
  retired the kernel. It is native `std` code and nothing in the page needs it.
- **The PWA needs no Tauri.** `npm run paces`, `npm run shell`, `public/sw.js`
  and the Pages workflow run with no Rust and no Tauri; the paces drive the
  native providers against fakes (`tools/paces-host.mjs`,
  `tools/paces-net.mjs`).
- **Same runtime, pluggable host.** The compiled runtime runs in a worker. Every
  machine call goes to the page, and the worker blocks on `Atomics.wait` until
  the page answers; a provider that answers late (`-1`) is retried by the page.
  So an async `invoke()` sits behind the same boundary as OPFS, and a native
  capability arrives as a mount or a device where it can, not as a new
  syscall.
- **Cross-origin isolated in both shells.** The worker needs
  `SharedArrayBuffer`: `public/sw.js` adds COOP and COEP in the browser, and
  `tauri.conf.json` sends them in the desktop window. In development
  `tools/dev-server.mjs` serves `dist/` with them, because the Tauri CLI's own
  dev server sends a content type and nothing else, so `tauri dev`'s page was
  not isolated and stopped at the "not cross-origin isolated" message (fixed
  2026-12-13).
- **Absent, not faked.** A browser mounts no `/mnt/host` and no `/dev/net`, and
  a native feature added below is likewise missing in the browser rather than
  imitated with something weaker.

## 1. The desktop app runs today's runtime

- [x] The window against the compiled runtime, on Windows. Done 2026-12-12:
      `node tools/tauri-check.mjs` starts the built app with WebView2's
      remote debugging on, types at its prompt and reads the console's cells,
      so the check is repeatable. Nine claims pass in WebView2 158: the engine
      check and the prompt's boot, cross-origin isolation, `/home` on the
      webview's store, `/mnt/host` listing, reading and writing the disk,
      `/dev/net` reading `https://example.com`, an image saved and restored,
      and Ctrl+C entering the break loop with `abort` back to the prompt.
      - **Found and fixed:** a file could not be created under `/mnt/host` on
        Windows. `hostStatus` read a failure's words, and Windows's words for
        a missing file ("The system cannot find the file specified") are not
        Linux's, so a create's not-found was read as an invalid path. The
        `fs_*` commands now reject with `{ kind, message }`, the kind from
        `io::ErrorKind`, and the page reads the kind (`cargo test` and
        `tools/paces-host.mjs` hold both sides). Every write of a new file
        there had failed since D2; the paces' fake bridge spoke Linux's words.
      - Build the window first: the page is embedded in the executable.
        `npm run tauri:build -- --debug --no-bundle` builds it (the wrapper
        now passes arguments through, and finds `~/.cargo/bin` when the shell
        has no `cargo`); `cargo install tauri-cli --version "^2" --locked`
        once, for the CLI.
- [x] `tauri build` on Windows gives an installer that runs without
      development tools. Done 2026-12-12: `npm run tauri:build` makes
      `wdos_0.1.0_x64-setup.exe` (NSIS, 2.85 MiB) and
      `wdos_0.1.0_x64_en-US.msi` (WiX, 3.96 MiB) under
      `src-tauri/target/release/bundle/`, fetching WiX and NSIS from GitHub
      the first time.
      - The NSIS installer installs for the current user with no elevation
        (`/S /D=<folder>`), and its uninstaller removes the folder and the
        registry entry. `tools/tauri-check.mjs --exe <installed exe>` passes
        all nine checks against the installed copy, and again with only
        Windows's own folders on `PATH`.
      - The release executable imports only Windows DLLs (`dumpbin
        /dependents`): the Visual C++ runtime is linked in, and the
        `api-ms-win-crt-*` imports are the Universal CRT that Windows 10 and
        11 ship. WebView2 is part of Windows 11; on a Windows 10 machine
        without it, the installer downloads its bootstrapper.
      - Not done: a machine that never had the tools, and the MSI, which
        installs for every user and so needs elevation. Both are
        [TODO-TEST-SANDBOX.md](TODO-TEST-SANDBOX.md), in Windows Sandbox,
        which is enabled and waits on a restart.
- [x] A CI workflow of its own, kept apart from `ci.yml` so the Pages deploy
      never waits on Rust: `.github/workflows/desktop.yml`, written
      2026-12-12. On `windows-latest` it builds `dist/`, runs `cargo test`,
      installs the Tauri CLI as a developer does (cached with `~/.cargo/bin`),
      runs `npm run tauri:build` and keeps both installers as the artifact
      `wdos-windows-<commit>`. It runs on a push to `main` that touches
      `src-tauri/`, the desktop's page files or the Tauri tools, on a `v*`
      tag, and by hand. A change to the page alone does not rebuild the
      installers: run it by hand before taking ones that should carry it.
- [x] The workflow's first run on GitHub succeeds, and its installer passes
      `tools/tauri-check.mjs --exe` once installed. Done 2026-12-12: run
      49036149595, for 112655d, took 15 minutes, most of it compiling the
      Tauri CLI before the cache had it. Its NSIS installer, downloaded with
      `gh run download`, installed for the current user, passed all eleven
      checks and uninstalled cleanly.

## 2. Hardening, before any new native power

- [x] A content security policy instead of `"csp": null`, done 2026-12-12:
      everything from the app's own origin, compiling Wasm
      (`'wasm-unsafe-eval'`), the module worker, and Tauri's IPC (`ipc:` and
      `http://ipc.localhost`); no objects, no `<base>`, no form posts. Tauri
      sends it as a header and adds hashes for its own scripts and a nonce for
      `index.html`'s inline style, so nothing needs `'unsafe-inline'`.
      `tools/tauri-check.mjs` reloads the page with its console attached and
      fails on any violation, then breaks the policy on purpose (a fetch from
      another origin) to show it is in force and that the console is heard.
      The probe, the demos and the manual load with no violation either.
      macOS and Linux reach the IPC through `ipc:`, which is allowed but
      untried.
- [x] Each custom command behind a permission of its own, done 2026-12-12.
      `build.rs` declares all of them in its app manifest (fifteen since
      section 3's `home_*` calls), so each needs `allow-<command>`, and
      `capabilities/default.json` grants the main window the ten the page
      calls: the six `fs_*` calls behind `/mnt/host` and a folder at `/home`,
      the three `home_*` calls, and `http_request`. `host_info`, `fs_get_root`,
      `fs_set_root`, `fs_read_text` and `fs_write_text` are registered and
      granted to no window, so a script in the page that reaches
      `__TAURI__` is refused them ("fs_set_root not allowed"), where before
      it could move `/mnt/host` anywhere on the disk. `tools/tauri-check.mjs`
      checks the refusal; each granted call was tried in the window.
- [x] **Settled 2026-12-12:** the page never calls `fs_set_root`. The root
      changes only through the native folder picker (section 3), so only a
      person choosing a folder moves `/mnt/host`, never a script. The picker
      that landed (section 3) points `/home`, not `/mnt/host`, so no window is
      granted `fs_set_root`, and the root is `WDOS_FS_ROOT` or the folder the
      app started in.
- [x] **Settled 2026-12-12:** `http_request` reaches any URL, as it did:
      `/dev/net` exists for local models and web APIs, and the page is the
      app's own code. Rust now refuses any scheme but `http` and `https`
      (`web_url`, with a `cargo test`), since the page's content security
      policy does not cover a request Rust makes; a `file:` URL is refused in
      words.

## 3. The computer's own files

Settled 2026-12-12, after Mini Micro: `/` is the system disk, rebuilt from
the app at every boot, and `/home` is a disk slot, as Mini Micro's `/usr` is.
The slot defaults to the app's own store (OPFS, as today) and can be pointed
at any folder on the computer. Pointing it elsewhere is a mount, never a copy:
the files it showed stay where they are, and pointing it back shows them
again. `/mnt/host` stays as it is, fixed at launch. This replaces the earlier
plan to copy `/home` into the app's data directory.

- [x] **The host key: Right Ctrl.** Done 2026-12-12, `src/os/host-key.js`.
      Held, every other key belongs to the page and never reaches a program,
      as VirtualBox's host key does, whether or not the page gives it a
      meaning; focus leaving the window releases it. Browsers tell Right Ctrl
      from Left (`event.code` `ControlRight`), so Left Ctrl and everything
      else stay the programs'. Host+O chooses `/home`'s folder; host+C
      interrupts, as Ctrl+C does, since the key keeps Right Ctrl+C from the
      console. A chord's action goes by the physical key, so AltGr+O on a
      layout where it types `ó` is still host+O.
- [x] **The host key is configurable,** done 2026-12-12: many laptops have no
      Right Ctrl (a Copilot key sits there), and most Macs have none. The
      control's **host key** button takes the next key pressed, which no
      program sees, and `localStorage` keeps it as `wdos.host-key` in both
      shells; Escape keeps the key there is. Keys that type a character, and
      Left Ctrl, either Shift, the Windows keys, Enter, Escape, Tab,
      Backspace, Delete, Space, Home, End and the arrows, are refused.
      `tools/paces-disk.mjs` holds it, and `tools/tauri-check.mjs` chooses
      Right Alt with the button and presses Right Alt+O in the window.
- [x] **`/home` can be swapped while the machine runs.** Done 2026-12-12:
      `Vfs.remount` puts a new disk at a mount point, as a new entry in the
      table, so a file already open on the old disk keeps working until it is
      closed. `src/os/disk.js` is the slot; `tools/paces-disk.mjs` holds both.
- [x] **The browser's folder.** Done 2026-12-12: `showDirectoryPicker`
      (Chrome and Edge) points `/home` at a folder. The handle is remembered
      in IndexedDB; the browser forgets the permission between visits, so a
      remembered folder waits for one click to reconnect, and until then
      `/home` is the store and the boot banner and the control say so.
      `tools/paces-disk.mjs` drives it against a fake picker and fake
      handles. Not yet tried by hand in Chrome, because the dialog needs a
      person.
- [x] **The desktop's folder.** Done 2026-12-12: Rust keeps `/home`'s folder as
      a second scoped root beside `/mnt/host`'s, selected by the `fs_*`
      calls' `disk` argument. `home_choose` opens the native dialog itself
      (`tauri-plugin-dialog`) on an async command's thread, and
      `disks.json` in the app's config folder remembers the folder for the
      next launch. The page never names a path, so `fs_set_root` stays
      granted to no window (section 2). WebKit has no `showDirectoryPicker`,
      so on macOS and Linux this is the only picker. `cargo test` holds the
      root and its memory, and `tools/tauri-check.mjs` presses Right Ctrl+O
      in the window (a debug build takes the folder from `WDOS_HOME_PICK`),
      reads and writes the folder through `/home`, and goes back to the
      store, which empties `disks.json` again.
- [x] **The disk control,** done 2026-12-12, above the image buttons: what
      `/home` is now (the app's store, or a folder's name), **choose
      folder**, **app's store** and, in the browser, **reconnect <name>**.
      The image list refills when the disk changes. The slot is `wdos.disk`
      for a caller outside the console.
- [x] **Ctrl+O retired,** 2026-12-12, and with it the browser's `/mnt/<name>`
      mounts: host+O and the disk slot cover the same need, and Ctrl+O is the
      programs' again. `src/os/picker.js` and `tools/paces-picked.mjs` are
      gone; the manual (chapters 1 to 4 and 7) and docs/fs.md describe the
      slot.
- [x] File associations and command-line arguments, done 2026-12-12:
      `wdos script.lisp` loads the script and `wdos session.wdimg` restores
      the image, and opening either file does the same.
      `tauri-plugin-single-instance` hands a second launch's file to the
      window already running, and focuses it. Settled with it:
      - **Images are `.wdimg`,** no longer `.img`, which on Windows is a disk
        image that Explorer mounts: an installer that claimed it would take
        that over. The image buttons, the manual and the runtime notes use
        `.wdimg`; the image list still shows an `.img` in `/home`, and
        `wdos old.img` still restores, but no installer registers `.img`.
      - **An opened file's folder becomes `/home`,** as if chosen with
        host+O, so a script's `(load "/home/helper.lisp")` finds the file
        beside it. Rust keeps the paths (`open_next` points `/home` and
        answers only names); the page waits for an empty prompt and types
        `(load "/home/…")` or `(restore "/home/…")`, so the console shows
        what ran.
      - `tools/tauri-check.mjs` launches the app a second time with a
        `.lisp` file, whose neighbour it loads, then with a `.wdimg` it
        saved, which restores; a first launch with a file was tried by
        hand. `cargo test` holds the arguments, and the release build makes
        both installers with the associations. Not yet tried: double-clicking
        a file after installing, which TODO-TEST-SANDBOX.md can add.

## 4. Network and databases

- [x] Stream `http_request` through a Tauri channel, so `/dev/net` reads a
      response as it arrives: a local model's tokens, rather than the whole
      body once the request has finished. Done 2026-12-12: `http_stream` sends
      the head and each chunk down a channel, and `http_cancel` stops it; the
      device answers reads as chunks arrive, and closing early cancels. The
      runtime's file input ports read lazily, so `(cat ...)` shows a body as
      it comes, and Ctrl+C reaches a read that waits. Found on the way: a host
      on this computer (`localhost`, `127.0.0.1`, `[::1]`) is now `http`,
      since a local model server has no certificate. `tools/paces-net.mjs`,
      `tools/paces-wasm.mjs` and `tools/tauri-check.mjs` (against a server it
      runs) hold it.
- [x] **Settled 2026-12-12: any request is files, after Plan 9's webfs.**
      `/dev/net/host/path` can only GET, and a local model generates only on a
      POST with a body; mapping methods onto open modes leaves PATCH and
      headers nowhere to go. Plan 9 makes a request one folder of files:
      opening `clone` makes a connection folder, text lines written to its
      `ctl` say the URL, the method and the headers, `postbody` takes the
      request's body, and opening `body` sends the request and reads the
      response. Every method and every header is the same kind of line, and
      every step is an open, a read, a write or a close, so the ABI needs
      nothing new. Unix itself has no file for a connection (a socket has no
      path, and bash's `/dev/tcp` is bash's), and a raw TCP device with HTTP in
      Lisp was set aside because https needs TLS, which only the host can do.
      The tasks below build it in this order.
- [x] **The design, written down** in docs/fs.md before any code, since the
      names and the grammar become the API. Done 2026-12-12, in docs/fs.md's
      "Any request: connection folders". Settled there, beyond the list
      below: a folder's numbers are never reused in a session; it lives while
      any handle on it is open; a `ctl` write is taken whole or not at all;
      `host`, `content-length`, `transfer-encoding` and `connection` are the
      host's to set; a folder's `body` opens on any status, a 404 included,
      while the shorthand keeps turning 404 into `-2`; sixteen connections at
      most. The bridge must also answer headers as a list, so a repeated one
      survives. The list it set out to settle:
      - The folder: `/dev/net/clone`, and `/dev/net/<n>/` with `ctl`,
        `postbody`, `body`, `status` and `headers`. Reading `clone` (or `ctl`)
        answers `<n>`, and the open `clone` is that folder's `ctl`, as in
        webfs, so the connection lives while it is open and goes when it and
        its files are closed: nothing to clean up by hand.
      - The `ctl` grammar, one line a command: `url <url>`, `request <METHOD>`
        (GET unless said), `header <Name>: <value>` (as many as needed), and
        perhaps `timeout <ms>` and `idle <ms>`. A line it does not know is
        `-7`, never ignored.
      - The response: `status` reads the code and its reason (`200 OK`),
        `headers` the response's headers, one per line, both once the head has
        come. `body` streams, as `/dev/net` does today.
      - The shorthand: `/dev/net/<host>/<path>` stays, as a clone that GETs,
        so today's programs and manual still hold. `clone` and numbers are
        reserved and are never hosts.
      - What each failure answers (a `ctl` line it refuses, `body` opened with
        no `url`, a `postbody` written after `body` was opened), and how many
        connections may be open at once.
- [x] **The device:** `src/fs/providers/net.js` serves `clone`, the
      connection folders and their files; the shorthand becomes a clone that
      GETs inside the device. `tools/paces-net.mjs` drives the grammar, the
      files and their lifetime against a transport in memory. Done
      2026-12-12, with 13 new checks (31 in all). Settled while building it,
      and written into docs/fs.md: any handle holds a connection, its folder
      and `status` included; closing `body` before its end cancels at once,
      since `body` opens once; an open of `postbody` with `truncate` starts it
      again, so `call-with-output-file` writes a whole body; `status`'s reason
      is the standard one for the code, which the device knows, so the bridge
      need not send one. The shorthand still sends only `url` and
      `timeout_ms`, so the window is unchanged; a folder's method, headers and
      body wait for the bridge.
- [x] **The bridge:** `http_stream` takes any method, the headers as a list
      of pairs, and a body as bytes rather than a `String`, and its start
      event answers the response's headers as a list, so a header that came
      twice survives. `cargo test` and the native.js bridge with it. Done
      2026-12-12: Rust takes headers as a list or a map and a body as text or
      bytes (a list of numbers, since the IPC is JSON), so `http_request`'s
      callers are unchanged; two new `cargo test`s (9 in all), and
      `tools/tauri-check.mjs` POSTs through a folder from the page, with a
      header given twice and a body that is not UTF-8, and reads `status` and
      a cookie set twice from `headers` (18 checks).
- [x] **One fd, written and read, from Lisp.** A connection is held by its
      `ctl`, which a program both reads (for `<n>`) and writes (the lines), and
      the runtime has no such port: an output file writes its text only when
      it closes. Add one, such as an input/output port on an open fd, without
      changing what `open-input-file` and `open-output-file` do. Done
      2026-12-12: `open-input-output-file` and `call-with-input-output-file`,
      in the compiled runtime only (the reference reads files whole and holds
      no fd; the documentation pace records why). Output to the port is not
      buffered: each `write-string`, `display` or `newline` is one write, sent
      before the call returns, so a command is at the device before `body`
      opens and no flush is needed; a write the device refuses is
      `write-string: refused: <path>`. Reading to its end leaves it open,
      unlike an input file, since `ctl` answers its number and then takes
      commands. `close-output-port` on such a port closes its file. Three new
      checks in `tools/paces-wasm.mjs`, and `tools/tauri-check.mjs` types a
      PUT through a folder at the prompt (19 checks).
- [x] **A Lisp library over the files,** `(require 'net)`: one procedure
      such as `(net-request method url headers body)` that answers the body as
      an input port, and the status and headers beside it. It is made only of
      the file operations above, so a program can always do the same by hand;
      the library makes a request shorter, never different. Done 2026-12-12,
      `lib/net.lisp`: `(net-request method url [headers [body]])` answers a
      response, with `net-response-status`, `net-response-headers`,
      `net-response-body` (an input port read as the body arrives) and
      `net-header`. It closes `ctl` once `body` is open, so closing the body
      ends the connection; a request that got no answer is `net-request: no
      answer in time: <url>` or `net-request: the request failed: <url>`; a
      line break in a header is refused before anything opens. Compiled
      only. Four checks in `tools/paces-wasm.mjs` against a `/dev/net` made
      by hand, and `tools/tauri-check.mjs` POSTs through it at the prompt (20
      checks).
- [x] **Checked and told:** `tools/tauri-check.mjs` POSTs with a header to
      its own server and reads the answer as it streams; the manual's chapter
      3 shows a request to a local model; docs/fs.md and DONE.md say what was
      built.
      **Done 2026-12-12.** Trying the manual's example on Ollama found a
      model's first load takes over a minute to start answering, past the
      ten-second head timeout, so `net-request` now sends a `timeout` from a
      `net-timeout` parameter, five minutes by default. Ctrl+C now reaches an
      open that is waiting, as it did a waiting read, and letting the folder
      go while the head is awaited cancels the request. tauri-check also stops
      a request with Ctrl+C before its head comes.
- [x] **Settled 2026-12-12: a native database is a device of its own,
      `/dev/sql`, shaped like `/dev/net`.** SQLite through `rusqlite`, in the
      desktop app only. `/dev/db` stays as it is in both shells: its
      `/dev/db/<key>` records are files of the platform's storage, and making
      the same path mean SQL in one shell and records in the other would break
      the programs that use it. As `/dev/net`'s requests are, a connection is a
      folder: `clone` makes one, `ctl` takes lines, and a `data` file reads the
      rows, so the ABI needs nothing new and the two devices read alike.
      Settled with it: a row reads as one Lisp datum a line, a vector such as
      `#(1 "ada" 100.5 ())`, which `read` takes, with `NULL` as `()` as
      `json-read` reads JSON's null, and the column names in a file of their
      own, as `headers` is `/dev/net`'s; and a database is named, not a path:
      `notes` is `notes.db` in the app's own data folder, so nothing else on
      the computer is reachable through it. Opening a `.db` under
      `/mnt/host` may come later. In the browser there is no `/dev/sql`.
      **Records, settled before it: done 2026-12-12.** `net`'s response was a
      tagged vector, which printed as a vector and which `vector?` and
      anything walking data by type took for one; a second library inventing
      its own would read differently. The choice was records or a written
      tagged-vector convention, and it was records: R7RS's
      `define-record-type` in both evaluators, a type of its own
      (docs/runtime.md, "Records"), past cog-lisp's dialect. `net`'s response
      is one, its accessors' names unchanged. The database library's
      connection and result objects are records; its rows are not, since a
      query's columns are known only when it runs, so a row is a vector or a
      list beside a list of the columns.

      The tasks below build it in this order.
- [x] **The design, written down** in docs/fs.md before any code, since the
      names and the grammar become the API. Done 2026-12-12, in docs/fs.md's
      "The database device: `/dev/sql`". Settled there: the folder's files
      are `ctl`, `query`, `params`, `data`, `columns` and `status`; `ctl`
      takes `database <name>` (1 to 64 letters, digits, `-` and `_`, folded
      to lower case) and `timeout <ms>` for another connection's lock; one
      folder is one connection, opened with the first statement, so a
      transaction spans statements, and one left open is rolled back when the
      folder goes; the database is in WAL mode. Opening `data` runs one
      statement, which uses up `query` and `params`, so nothing is bound to
      the wrong one, and `data` opens again for the next; more than one
      statement in `query` is refused. Parameters are Lisp data, as rows are,
      and their count must match. A `BLOB` is a vector of byte values both
      ways; `#t` and `#f` bind as 1 and 0. `columns` is one Lisp vector of
      strings. `status` reads `ok <changes> <rowid>` or `error <message>`,
      which is how a program learns why `data` was `-7`; `-8` is a lock held
      past `timeout`, `-5` the sixteenth connection or a 4 MiB limit. Rows
      are fetched in batches as they are read, and the folder's last handle
      closing interrupts a running statement. Values cross the bridge tagged,
      an integer as digits, so 64 bits arrive exact. The list it set out to
      settle:
      - The folder: `/dev/sql/clone`, and `/dev/sql/<n>/` with `ctl`, the
        statement, its parameters, `data`, `columns` and a status, as
        `/dev/net`'s are; reading `clone` answers `<n>`, the open `clone` is
        the folder's `ctl`, and the folder lives while a handle is open.
      - One folder is one SQLite connection, kept across statements, so
        `BEGIN` and `COMMIT` work: whether `data` may be opened again for each
        new statement, where `/dev/net`'s `body` opens once.
      - The statement: SQL runs over lines, so it is a file written whole, as
        `postbody` is, not a `ctl` line. Whether a file may hold more than one
        statement.
      - Parameters, bound and never pasted into the SQL, so a value cannot
        change the statement: how a program writes them (Lisp data, one a
        line, as the rows are read?), and which types they take.
      - The values: `INTEGER` an exact integer, `REAL` a float, `TEXT` a
        string, `NULL` `()`; what a `BLOB` reads as, since the language has no
        bytevectors.
      - What a statement that returns no rows answers (rows changed, the last
        row id), and what each failure answers: a database name that is not a
        name, SQL that does not parse, a constraint broken, a database
        another connection has locked.
      - Limits: how many connections, how large a database or a result, and
        how a long query is stopped (Ctrl+C, as a waiting read is).
- [x] **The bridge:** `rusqlite` with its own SQLite built in, and commands to
      open a named database in the app's data folder, run a statement with
      its parameters, step its rows, and close; connections held in Rust by
      number, as `http_stream`'s requests are. `cargo test`, and the
      native.js bridge with it. Done 2026-12-13: `src-tauri/src/sql.rs`
      (rusqlite 0.44, bundled), each connection on a thread of its own so a
      statement keeps its rows between batches; `sql_open`, `sql_run`,
      `sql_next`, `sql_end` and `sql_close`, granted to the window, and
      `nativeSql` in `src/os/native.js`. Values cross tagged (`{"int":"…"}`,
      `{"real":"…"}`, `{"text":…}`, `{"blob":[…]}`, `"null"`), so 64 bits
      arrive exact. A failure is `failed`, `busy`, `interrupted` or `gone`,
      with SQLite's words, without the SQL and offset rusqlite adds to a
      syntax error. Settled while building it: `changes` counts from the
      statement's start, triggers included, since SQLite's own count is the
      last `INSERT`'s even after a `SELECT`; a debug build takes the folder
      from `WDOS_SQL_DIR`, as `/home`'s picker takes `WDOS_HOME_PICK`. Five
      new `cargo test`s (14 in all), and `tools/tauri-check.mjs` drives the
      bridge from the page (23 checks).
- [x] **The device:** `src/fs/providers/sql.js` serves `clone`, the folders
      and their files over a transport, and a pace drives the grammar, the
      files and their lifetime against a SQLite in memory or a fake. Done
      2026-12-17: the page mounts it at `/dev/sql` over `nativeSql` in the
      desktop only (`createRoot`'s `sql`), and `tools/paces-sql.mjs` (15
      checks) drives it against real SQLite, Node's own `node:sqlite` behind a
      transport shaped like the bridge (`tools/sql-transport.mjs`), with a fake
      for a statement interrupted when its folder goes. Parameters are read and
      rows written with the reference evaluator's reader and printer, so a row
      reads back with `read`; one check types docs/fs.md's step by step at the
      compiled REPL and reads the rows with its `read`. Settled while building
      it, and written into docs/fs.md: `database` is fixed once a statement
      reached SQLite; `query` and `params` cannot be opened while `data` is;
      `columns` is `-7` after a failed statement; `data` holds only rows not
      read past, fetched 64 at a time, and a seek to its end fetches the rest;
      `timeout 0` is allowed. `tools/tauri-check.mjs` runs statements through
      the page's `/dev/sql` against the window's SQLite (24 checks, all
      passing). Found on the way: the window check had stopped recognizing
      the prompt once it became the styled `[/home]>`, so five checks failed
      and two waits only ever timed out; those timeouts had hidden lines typed
      before the line editor took input. It now drops the directory segment
      from the prompt, and `type` waits until the line editor owns input and
      the screen is still, as tools/paces-examples.mjs does (24 of 24 in three
      consecutive runs).
- [x] **A Lisp library over the files,** `(require 'sql)`, made only of the
      file operations above: a connection and a result are records; a row is
      a vector, beside the list of the columns. Done 2026-12-17,
      `lib/sql.lisp`: `sql-open`, `sql-close`, `call-with-sql-connection`,
      `(sql-run connection sql param ...)`, which answers a result with
      `sql-result-columns`, `sql-result-rows`, `sql-result-changes` and
      `sql-result-rowid`, and `sql-transaction`, which commits when its thunk
      returns and rolls back when it leaves any other way; `sql-timeout`
      (5000 ms) is written to `ctl` before each statement. A statement that
      fails is an error in `status`'s words (`sql-run: near "selec": syntax
      error`); a bytevector parameter is sent as the vector of its bytes.
      Compiled only, as `net` is. Two checks in `tools/paces-sql.mjs` drive it
      at the compiled REPL against real SQLite (17 checks).
- [x] **Checked and told:** `tools/tauri-check.mjs` makes a table, inserts
      with parameters, and reads the rows back from the prompt; the manual
      shows a database; docs/fs.md and DONE.md say what was built. Done
      2026-12-17: the window check types `(require 'sql)` and a session at the
      prompt against the window's SQLite (25 checks, all passing). Chapter 16
      of the manual, "Databases", builds a table of notes and covers values,
      errors, transactions, locks and the files underneath;
      `tools/paces-manual-sql.mjs` runs its examples in order and holds each
      to the output the chapter prints. Chapter 3 lists `/dev/sql` and points
      to it. Found on the way: the Node transport left a statement that failed
      mid-step un-reset, so its connection kept an old read snapshot and missed
      another's commit; it now resets it, as the Rust bridge's drop does.

## 5. Host processes

`/dev/proc`: run a native program from the prompt and read its output as a
file. Only programs a person has allowed run. The worker can wait, so a run can
look like a plain call from Lisp. Section 2, its prerequisite, is done.

- [x] **Settled 2026-12-17: a person allows a program once, in a native
      dialog, and it starts in `/home`'s folder.** The first time a program is
      asked for by name, Rust finds it on `PATH` and asks *Allow wdos to run
      git (path)?* in a dialog the page cannot answer; the answer and the path
      shown are kept in `programs.json` in the app's config folder, which a
      person may also edit and the page never writes. Not
      `tauri-plugin-shell`'s scope, which this box first named: that scope is
      fixed when the app is built, so it cannot hold programs a person allows
      while it runs. A program starts in the folder `/home` is pointed at
      (host+O), the one a person chose to share, and is refused while `/home`
      is the app's own store. Settled with it, following `/dev/net` and
      `/dev/sql`: a run is a folder of files (`clone`, `ctl`, `stdin`,
      `stdout`, `stderr`, `status`), the program is started directly with no
      shell, and the last handle let go kills it.

      The tasks below build it in this order.
- [x] **The design, written down** in docs/fs.md ("The program device"),
      2026-12-17, before any code: the allowing and `programs.json`, the
      folder, no shell and no batch files on Windows, the files and `ctl`'s
      commands, the start at `stdout`'s open, streamed output with a pull from
      Rust so a program that writes more than is read waits, `stdin` and when
      it is closed, `status`, the limits, and the library's shape after
      `uiop:run-program`.
- [x] **The bridge:** Rust commands, each behind its own permission, to start
      an allowed program in `/home`'s folder (asking in the dialog the first
      time and keeping the answer in `programs.json`), write and close its
      standard input, read its output and error output a request at a time,
      report its status, and kill it with its process tree. `cargo test` for
      names, `programs.json`, batch files and the folder. Done 2026-12-17:
      `src-tauri/src/proc.rs`, seven `proc_*` commands (eight once the device
      added `proc_wait`) and `nativeProc` in
      `src/os/native.js`. Names fold to lower case; a name that leads nothing
      or to a script is never asked about and nothing is kept for it; a
      `programs.json` that does not parse refuses everything. Nine `cargo
      test`s, among them real runs of the system's `sort` (input before and
      after the start, end of file, an error exit) and a killed `ping`/`sleep`.
      `tools/tauri-check.mjs` drives the bridge in the window, with
      `WDOS_PROC_DIR` and `WDOS_PROC_ASK` standing in for the config folder and
      the person (26 checks, all passing); no program was left running.
- [x] **The device:** `src/fs/providers/proc.js` serves `clone` and the folders
      over a transport, and a pace drives the grammar, the streams and their
      lifetime against a fake. Done 2026-12-17, mounted at `/dev/proc` only
      where the page gives a transport. Building it added a sixth file,
      `wait`, which reads as `status` does once the program has ended (the end
      of `stdout` is not the program's end), with `proc_wait` behind it; and
      the bridge now drains error output as it comes, up to 4 MiB, since a
      reader that reads `stdout` to its end first would otherwise leave a
      program that writes much error output waiting forever (a tenth `cargo
      test` writes thousands of error lines). `tools/paces-proc.mjs` runs real
      programs, Node with `-e` scripts, through `tools/proc-transport.mjs`
      (15 device checks).
- [x] **A Lisp library over the files,** `(require 'proc)`: `run-program`, and
      `process-start` with its ports, `process-wait` and `process-kill`. Done
      2026-12-17: `lib/proc.lisp`, with `run-program/input`, `process?`,
      `process-name` and `process-close` beside them; its input port is opened
      with `open-input-output-file`, which writes through, so `stdin` takes
      that open too. Two checks at the compiled prompt in
      `tools/paces-proc.mjs`; listed in the glossary.
- [x] **Checked and told:** `tools/tauri-check.mjs` runs an allowed program from
      the prompt and reads its output, sees a refused one refused and a killed
      one killed; the manual shows it, with an example program; docs/fs.md and
      DONE.md say what was built. Done 2026-12-17: the window's check runs
      `sort` on a file in `/home`'s folder and on input, sees a failing `sort`
      fail, `hostname` refused and a slow program killed, and no run left (27
      checks, all passing). Chapter 17, "Host programs", with
      `tools/paces-manual-proc.mjs` running its seven examples, and
      `docs/examples/proc.lisp`, in the examples pace.

## 6. The installed web app

- [x] The manifest: a description that is true (it still says "a
      browser-hosted DOS environment compiled to WebAssembly"), `shortcuts`,
      `file_handlers` with `launchQueue` for `.lisp` and `.wdimg` files (section
      3's associations, in the browser), and a `share_target` that hands text
      or a script to the prompt. Done 2026-12-17. Settled with it: **an opened
      file runs**, as on the desktop, but the browser gives no folder, so it
      is copied to `/tmp/opened/` and its neighbours are not there; **what is
      shared waits for Enter**, put in the line editor (`offerHostLine`) and
      never entered, a long text or a file saved under `/tmp/shared/` with a
      `load` offered. `launch_handler` `focus-existing` sends a file to the
      window already open; `sw.js` keeps a share in a cache of its own, which
      a new version keeps, and sends the page to `./?shared`.
      `src/os/arrivals.js` decides; `tools/paces-arrivals.mjs` holds the
      manifest, the plans, the worker taking a real form post and the editor
      (8 checks). Not yet tried by hand in an installed Chrome, since
      installing and the Share menu need a person.
- [ ] The clipboard, in both shells: paste into the line editor, and copy from
      the screen. Nothing in `src/` uses the clipboard yet.
- [ ] Keyboard Lock in fullscreen, so chords such as Ctrl+W reach the console
      instead of the browser.
- [ ] An update notice: when `sw.js` installs a new version, say so at the
      console instead of switching silently on the next load.
- [ ] **To try:** the folder picker as a Lisp call. Host+O exists because a Lisp
      call could not wait, and with the worker it can. Open: whether the Enter
      that ran the line still counts as the user activation
      `showDirectoryPicker` needs by the time the call reaches the page.

## 7. Small comforts

- [ ] The window's size and position remembered between runs
      (`tauri-plugin-window-state`).
- [ ] Signed builds, and updates through Tauri's updater plugin, once section
      1's workflow exists.

## 8. WebAssembly features in each webview

The compiled runtime ([docs/runtime.md](docs/runtime.md)) needs WasmGC, `i31ref`,
tail calls through function references, `exnref`, GC types shared between
modules, and a shared table of `eqref`. Open `probe.html` (from `public/`, at
the site root) in the webview. It prints a verdict and a JSON record. Paste the
record here, with the OS and webview version. Each needs a machine of that
kind; neither can be run from Windows.

- [x] Windows, WebView2: Edge 158 has every needed feature, and JSPI too
      (probed headless on 2026-12-10). WebView2 is the same engine.
- [ ] macOS, system WebKit: the first macOS release whose WebKit has all of them.
- [x] Linux, WebKitGTK: 2.52.6 on Ubuntu 26.04 has every needed feature. The
      engine check passes and the prompt boots in `npm run tauri:dev`
      (2026-12-13). Two things around it were missing, both fixed:
      `crossOriginIsolated` is false on `tauri://localhost` — WebKitGTK
      delivers the COOP and COEP headers over http, as the development server
      serves them, but ignores them on the custom scheme — and
      `SharedArrayBuffer` was absent even on the isolated http page. It is
      turned on with JavaScriptCore's `JSC_useSharedArrayBuffer`, which
      `src-tauri/src/main.rs` sets before the window opens, and
      `canRunInWorker` stays strict for browsers (isolation and a buffer) and is
      relaxed only for the window, where it asks the engine for a buffer instead
      of reading the flag. Probed in the built app: a worker received the page's
      buffer and `Atomics.wait` woke it, with `crossOriginIsolated` false.
      **Then the first line's module failed to link** — `error: the machine
      stopped: imported Tag rt:tag0 signature doesn't match the imported
      WebAssembly Tag's signature`, though the runtime's and a line's tag
      sections were identical (three tags of type 16). **Fixed in the compiler,
      2026-12-13.** The cause was the type layout, not the payload: every type
      sat in one rec group, and the tags' type was a member of it. WebKitGTK's
      JavaScriptCore links a tag import whose type is a bare func type, but not
      one that is a rec group's member; V8 accepts either. Two probes showed it
      in the window: a two-module pair with the tag's type inside a group failed
      and the same type outside a group linked, and linking the real runtime to
      a real line failed until the tag's type was declared outside the group.
      So type 40 now repeats the tags' `(func (params eqref) (results))` after
      the group, `compile.lisp` writes `(tag 40 40 40)`, and a line imports
      `rt.tag0` to `rt.tag2` at 40. Indices 0 to 39 stay where they were, so
      nothing else in the ABI moves. Both seeds were rebuilt from the reference
      evaluator (`npm run compiler -- --from-scratch`), because a line built with
      the new layout cannot link against a runtime built with the old one.
      Probed in the Linux window with the platform config moved aside: the
      compiled REPL boots, the prompt appears, and `(+ 1 2)` answers `3`, with
      the worker running the runtime and the compiler. The `?kernel=cog`
      platform files are gone, so Linux, macOS and Windows run the same REPL.
      The spike also showed that a line could do without tag imports at all —
      `catch_all_ref` carried a GC payload across modules, and a module could
      classify a foreign exception by rethrowing it into a `try_table` that
      names its own tag (every shape answered 7) — so that remains a fallback if
      a future engine breaks tag linking again.

## Deferred

- [ ] A second slot, as Mini Micro's `/usr2`, and a disk in a file, as its `.minidisk` (a zip that mounts like a folder).
