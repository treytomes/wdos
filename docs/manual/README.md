# The wdos user manual

wdos is a DOS-style console that runs in your browser. Its command language is
Lisp. This manual is for people who use it: how to start it, how to work at its
prompt, where your files live, how to load, run and compile programs, and how to keep
a whole working session as an *image*.

The other files in the repository's
[`docs/`](https://github.com/treytomes/wdos/tree/main/docs) folder describe how
wdos is built. You don't need them to use it.

wdos ships this manual with the site: the published copy is
<https://treytomes.github.io/wdos/docs/manual/>, and the console page's **user
manual** link, at the bottom right, opens it. Each chapter below is a page
there too.

## Chapters

1. [Getting started](01-getting-started.md): what wdos is, how to launch it,
   and a first session that covers everything else briefly.
2. [The prompt](02-the-prompt.md): typing forms, what gets printed, the keys,
    native multiline Copy/Paste with staged Enter execution,
   and how to look up documentation.
3. [Files and directories](03-files-and-directories.md): the tree under `/`,
   what survives a reload, the programs in `/bin`, and reading and writing
   files from Lisp, and safely extracting ZIP archives.
4. [Source files: loading and compiling](04-source-files.md): getting `.lisp`
    files onto the machine, native `wdos file.lisp` capture tests, `load`, `run-file`, entry guards, `compile-file`, `.wasm` modules, `require`
   and the boot script.
5. [Images](05-images.md): what an image is, `save` and `restore`, the buttons
   on the page, and what an image does and does not carry.
6. [Errors, the break loop and interrupting](06-errors-and-the-break-loop.md):
   reading an error, choosing a restart, Host+C, and handling errors in your
   own code.
7. [When something goes wrong](07-when-something-goes-wrong.md): the page will
   not start, `home: memory only`, a browser without the folder picker, and a
   form that never returns.
8. [Glossary of built-in forms](08-glossary.md): every built-in name, grouped
   by section, with its call form and what it does.
9. [Records: a type of your own](09-records.md): what a record is,
   `define-record-type`, fields and modifiers, and a worked example.
10. [Hash tables](10-hash-tables.md): keys and values, the procedures that work
   on a table, how keys are compared, and a worked example.
11. [Regular expressions](11-regular-expressions.md): a pattern as text or as
    data, the words of a pattern, a match and its groups, replacing and
    splitting, and what a pattern cannot do.
12. [Console, input and program layers](12-console-input-and-layers.md):
    complete signatures, drawing/state rules, legacy raw events and
    [general keyboard events](12-console-input-and-layers.md#general-keyboard-events)
     with exact shortcuts and recovery, opt-in Unicode text/composition/native
      replacement, bounded context and selection,
      mouse/wheel coordinates and a finite mixed-device loop,
      explicit OS clipboard text/permissions/browser actions, live terminal ports, frame timing, program text/pixel layers, owned bitmap
       snapshots, PNG file loading/saving, owned sprites, tile maps, CPU tile-set
         composition, owned off-screen displays/portable captures, the finite six-scene
         Lisp display tour and startup recipes.
13. [Network resources](13-network-resources.md): desktop HTTP requests,
    JSON and streamed model replies, connection folders, cleanup/timeouts,
     safe text downloads and current unsupported capabilities.
14. [Audio](14-finite-audio.md): genuine Enable sound activation,
    immutable signed16 clips, tracked voices, bounded overlap, readiness, image
     restrictions, deterministic seeded synthesis, bounded audio-clock PCM
     streaming, cleanup and examples.
15. [Standalone application pages](15-standalone-applications.md): package one
    app with explicit dependencies, direct startup, an offline static shell and
    no personal home or general REPL.
16. [Databases](16-databases.md): desktop SQLite by name, statements with
    bound parameters, rows as vectors, errors, transactions, locks and the
    `/dev/sql` files underneath.
17. [Host programs](17-host-programs.md): the computer's own programs,
    allowed once, run for their output or started and talked to through
    ports, failures, kills and the `/dev/proc` files underneath.
18. [XML](18-xml.md): documents read as SXML lists, the helpers that take
    them apart, writing them back, namespaces mapped to your prefixes, what
    is refused and the bounds.
19. [Raster drawing](19-raster-drawing.md): `(require 'raster)`, shapes
    filled into pixel buffers in Lisp, smooth or crisp, moved by transforms,
    and made into images and tile sets; the rendering rules, speed and
    bounds.
20. [SVG graphics](20-svg-graphics.md): `(require 'svg)`, standard SVG files
    from an editor read as list data: the subset, the normalized document,
    refusals and the sample drawings in `/usr/images`; optional strict Tiled
    TMX/TSX map data and an explicit F6 example.
21. [Shared data and math](21-shared-data-and-math.md): bounded UTF-8/file input,
    generic dotenv, data-only `.sexp` and GRFON, explicit-state random numbers,
    vector math, CP437 tables and incremental SHA-256.

## Conventions

Examples are real sessions. A line that starts with `>` is what you type after
the prompt, and the lines below it are what wdos prints:

```lisp
> (+ 1 2)
3
```

`1>` and `2>` are the prompts of the break loop ([Chapter 6](06-errors-and-the-break-loop.md)).
Words such as *procedure*, *form* and *answers* are explained in
[Chapter 2](02-the-prompt.md#words-this-manual-uses).

## Keeping this manual current

Chapter 8 is generated from `lib/documentation.lisp`, the same data that
`(documentation 'name)` reads at the prompt. After that file changes, run:

```sh
node tools/manual-glossary.mjs           # rewrite docs/manual/08-glossary.md
node tools/manual-glossary.mjs --check   # fail if it is out of date
```

Chapters 1 to 7 and 9 to 14 are written by hand. `npm run site` converts them to the HTML
pages in `dist/docs/manual/` with `tools/manual-site.mjs`, and the offline shell
precaches those pages; a link to a chapter's `.md` file becomes a link to its
page. Each chapter page also links to the chapter before it and the one after,
in chapter order. The chapter order is the file name order, so a new chapter
need only be named with the next number. Their examples were typed into the
compiled REPL again on 2026-12-13. If the prompt's wording changes, the examples
need updating too.
