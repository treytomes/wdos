I'm studying how existing libraries like `sfx`, `sql` and `proc` are registered, documented and tested, so Track I's new libraries follow the same pattern. Then I'll start with I1.

Both evaluators are fast enough for the load-time rasterizer, and records, bytevectors and colors survive a session image. Since the native ellipse and polygon operations distort shapes crossing the buffer edge, I'm moving the helpers to Lisp and recording these decisions in the design docs next.

I'm recording the I1 decisions in the three design docs. Then I start I2, the pixel-display helpers.

The I2 helpers (circles, arcs, Bézier curves, thick lines) are now in `lib/display.lisp`. Next I'm rebuilding the compiled runtime so it includes them, then testing them in both evaluators.

I'm adding the documentation entries for the five new helpers, then rebuilding and running the new paces in both evaluators.

Both evaluators now pass the I2 checks; in the reference evaluator, `apply` takes two arguments and `map` takes one list, which I'm saving to memory before writing I2's example and docs.

Now the manual. Chapter 12's pixel-drawing section is next.

Another session is changing public/app.js, src/display/text.js and a new src/os/arrivals.js in this tree, so I'm checking which of those overlap my files before separating the two sets of work.

The other session is also editing public/sw.js for a share-target feature, which would mix into one cache version under npm run shell. I'm moving Track I to its own branch, track-i, in a separate worktree, then restoring this checkout's files as the other session left them.

The main checkout now holds only the other session's work, plus my new memory note. From here on Track I lives on the `track-i` branch. Next I'm verifying I2 in the worktree.

The reference evaluator caps journaled host calls at 256 per datum, and pixel-curves exceeds that, so I'm marking it compiled-only, as sprite-animation.lisp already is, and checking that the reference evaluator refuses it cleanly.

The curves example draws more pixel calls than the 256-call budget allows, so I'm documenting it as a compiled-session example like sprite-animation and updating the reference check to expect the budget refusal.

I2 passes: graphics 127/127, examples 117/117. Next I'm fixing three type-check complaints in the new pace before committing.

I2 is committed on `track-i`. Next is I3, XML reading: I'm reading the XML design and an existing library's layout to model it on.

I'm writing the I3 reader in lib/xml.lisp next, plus an XML docs section that needs a compiler rebuild. First I'm checking which string and hash-table procedures both evaluators share.

Both evaluators have `string-search`, so I'll use it for comment, CDATA and PI ends. Writing the library now.

Now a quick smoke test of the reader in both evaluators.

Reading works the same in both evaluators. Now checking the error messages.

Errors name the line and column the same way in both evaluators. Next I'm writing the I3 pace module: well-formed and malformed documents, each refusal, the bounds, namespaces and the helpers.

Most failures are test-side mistakes like escapes, symbol printing and column numbers. The real issue is that `documentation-category` returns `#f`, so I'm checking how the documentation gets loaded.

Library docs come from their own docstrings rather than documentation.lisp, which only feeds the glossary, so the pace should check the documentation field instead of the category.

Compiled fails at nesting 64 inside a `guard` but passes at 40, which suggests a runtime heap-frame clash with the `define`s in `content!`. I'm hoisting those two helpers out of the loop and retesting.

Hoisting fixed it, which points at a compiled-runtime bug. Before recording it, I'm confirming it with a minimal reproduction.

A compiled-code bug makes an internal `define` inside a named-`let` body return unspecified under deep recursion; I'll note it as out of scope for Track I and work around it while I fix the remaining tests.

All 11 XML checks pass in both evaluators. I'm recording the runtime bug as a memory, then writing chapter 18 and the example.

Writing the `xml-read.lisp` example and chapter 18 now.

The example passes. Next is chapter 18, plus a pace that types each chapter example into both REPLs and compares the output.

Clean up the leftover `want` scaffolding I wrote in that check:

The one failing test is an environment issue: Windows blocks symlink creation without developer mode (EPERM), and everything else passes. Next I'll update the AGENTS note, the I3 ticks, and commit.

I3 is committed. The compiled runtime bug gets its own session card so it doesn't block Track I.

**Fix compiled inner `define` under heap frames.** This proposes a separate session to fix the compiled-runtime bug I found while writing the XML reader.

Starting I4, writing XML.

The I4 design has `xml-write` validating the full tree before writing, so a malformed node writes nothing, and it maps the root namespace to the default with other namespaces declared on the root. Attribute tabs, newlines and CRs are written as character references to survive a round trip.

The XML writer is drafted. I'm fixing a missing closing parenthesis in it, then I'll test round trips.

Round trips work in both evaluators. Next I'm writing three realistic fixtures (Inkscape-, Illustrator- and Tiled-style files) and the I4 paces.

A misplaced `(@ ...)` is reported as "not an element", which is accurate. I'm updating that expectation.

All 17 XML checks pass. Next come I4's docs: the `xml-write` entry, chapter 18's writing section, `docs/xml.md`, and the round-trip example.

I4 is committed. I5, `rgba->image`, comes next. It adds new graphics operations to the host and worker transport, so I'm re-reading its design section first.

I'm reading the host's bitmap store and the tile map's staged upload, so I can mirror them for `rgba->image`.

I'm implementing the staged upload. The host gets operations 209 to 212 in `src/os/bitmap.js` and `graphics.js`, and both evaluators allow the larger chunk packet. The Lisp side follows.

Now the Lisp side, in `lib/display.lisp` beside `make-image`:

In the reference evaluator, 64 uploads in one datum exceed the replay journal, as designed. The pace will make them in four lines of 16.

The I5 checks pass. Two strengthenings next: compare the drawn image to the reference `PixelDisplay`, and test unwind cancellation by injecting a host failure mid-upload.

The I5 checks pass, and the image-handle refusal is already covered by F4's handle checks. I'm now looking at how F4–F7 are checked in the standalone-application box.

The app's paces expect /tmp/opencode, which Windows Node reads as C:\tmp\opencode and which doesn't exist here, so I'm creating that empty folder so the module can run.

The standalone application passes. Next, the desktop-window box: I'm checking what `tools/tauri-check.mjs` needs.

No desktop build exists in this worktree. I'll add the check to `tools/tauri-check.mjs`, then build the app in the background, reusing the main checkout's cargo target folder.

There's plenty of disk space, so I'll do a separate debug build in the worktree in the background. That leaves the other session's build untouched. Meanwhile I'll write I5's docs.

Writing I5's docs across the manual, `docs/display.md`, the graphics boundary and `docs/os.md`, plus the example.

The desktop build is done, but two reference failures remain: the journal stores more than raw pixel bytes per chunk, so my capacity precheck was too generous, and something in the F3 examples check is still failing. I'm looking at what the journal records next.

About three journaled calls per chunk, so one reference line holds about 240 KB, not 700 KB. I'll make the precheck count three calls a chunk and correct the docs to match.

The rgba-image example passes; the failure came from the transcript-wide check picking up pixel-curves' expected error. I'm limiting each example's assertions to its own output.

All 131 graphics checks pass. Now the real desktop window: the check opens the app window briefly while it runs.

The window printed `(uploaded 77 77)`, the right answer. The check probably timed out before the reply arrived. I'm giving it a longer wait and rerunning.

The typed line wrapped across screen rows, so the helper couldn't find its echo. I'm splitting it into short lines.

My check left a released image in a global, and session images rightly refuse any reachable image handle. That broke the following save check. The cleanup will clear the global.

All 28 desktop checks pass, with `/dev/net` skipped. Next: regenerate artifacts, record the reference-evaluator decision in `raster.md`, tick I5, and commit.

The symlink failure is the same Windows EPERM as before, so it's environmental. Fixing the two type errors:

I5 is committed. Next is I6, the `(require 'raster)` library. I'm reading its design first.

I6 is the biggest step: a pure-Lisp scanline filler with 4×4 coverage, curves flattened after transform, and premultiplied RGBA. I'm writing lib/raster.lisp next.

The new raster library has a paren error in one helper. Fixing it, then testing fills.

Fills draw the same circle in both evaluators. Next: the I6 pace module, documentation section and speed measurement. First, how I1's session-image check was driven:

Writing `tools/paces-raster.mjs`:

The fill tests are fine; the remaining failures are in the tests themselves, apart from one premultiplied-storage rounding behaviour I'll document. Next I'll fix the test setup.

Two of my expected values were wrong: a crisp pixel-centre sample falls outside the half-open shape, and inexact numbers print as `12.0`. I'm enlarging the vertex-bound test curve so it reaches the limit.

The half disc looks right. I'll print its actual area to see how far it is from the ideal:

The fill matches the expected area for the 1/8-pixel tolerance, so I'll loosen the test's chord tolerance, take the premultiplied 51, and have polygon-path report its own name.

All 11 raster checks pass in both evaluators. Next, the rest of I6's definition of done from TODO.md:

Next I'm measuring fill speed against the budget. I'll take the minimum of five interleaved runs, timed in Lisp.

The compiled runtime runs about twice as slow as the reference evaluator, and the 256×256 sheet takes 3.8 s against a 3 s budget. I'm switching the interior spans to a difference array and giving opaque pixels a direct write.

Both performance budgets pass now. The compiled clock ticks only every ~16 ms, so I'm timing a few primitives to see why the compiled runtime still trails the reference evaluator.

In the compiled runtime, `(exact (floor x))` costs about 6.5 µs, about 18 times the reference evaluator's. That's the cost. Checking which half is slow:

The conversion splits every float into mantissa and exponent and multiplies them as exact integers. An integral float that fits a fixnum needs none of that. Looking for a direct primitive:

Fixnums are 31-bit here, so I'm adding a fast path to `%fl->exact` for integral floats under 2^26, then rebuilding the compiler and shell since this is a runtime change.

`exact` is 19 times faster (1236 → 64 ms for 200,000 calls). Rerunning the fill benchmark:

The 256×256 sheet now takes 586 ms compiled instead of 3.8 s. For tiles, I'll time 20 in a loop, to get under the clock's resolution:

Benchmarks show the compiled draws running faster than the reference on all three cases, at 3.95 ms against 5.35 ms for the anti-aliased tile and 569 ms against 854 ms for the sheet. I'm adding the image-handle refusal check next, then the documentation.

I'll generate the documentation entries from the library's own docstrings, so the two can't drift:

Next, the session-image check also needs to show that an image from `raster->image` refuses saving:

All 11 pass. Next, the `raster-tile.lisp` example. I'm looking at how `rgba-image.lisp` and the tile-map calls are written:

Now the example. A small sheet of four 16×16 tiles is drawn in code: grass, grass with flowers, a dirt path and a stone. It becomes a tile set and is laid out as a map:

I'm adding an I6 example check next to F6's tile examples in both evaluators, covering silent loading, clean teardown, refusal of a busy layer, and pixel output.

Two issues:
- My sample point caught a pebble's soft edge, so I'll move it.
- The compiled test prompt doesn't have `/lib/raster.lisp`. Checking how that prompt seeds library files:

Both pass. Before writing the chapter, I'm rendering the sheet to a PNG to check it by eye:

The sheet reads correctly, but the grass blades come out as plain dark bars. I'll make each one a two-blade tuft, which suits crisp pixel art better:

The tufts read as grass now. Next, chapter 19. I'm checking how chapter 18 is wired in and checked, so I can do the same:

Writing chapter 19. Each typed example's output gets filled in from real runs, then checked:

Adding chapter 19's check to `paces-raster.mjs`, as chapter 18 has, and running it:

I made two mistakes: pixels on a shape's left edge count as inside and on the right edge as outside, so the crisp result is (255 255 0 0), and I centred the slime's eyes on pixel centres so they render solid.

All 15 pass. Next, the I6 wiring: manual index, service worker, a name-clash check, and the speed record.

I6 is nearly done. I'm fixing two type errors in the new test file, then running the wider checks before committing.

While those modules run, I'm reading I7's checklist:

I'm starting the raster-stroke! module (I7): its outline is built in path units and transformed, so strokes skew with their shape, and every piece fills in one nonzero pass with a rational circle for round joins and caps.

Now the stroke itself, at the end of the library:

The stroke rendering matches across both evaluators, covering miter, round joins and caps, crisp one-pixel outlines, and square caps on zero-length subpaths. Next I'm checking the background module run.

The background run hasn't printed yet. While it runs, I'm writing I7's paces:

I'm shifting the miter-limit apex half a pixel so crisp samples don't miss the thin tip, and adding a vertex count to the stroke builder so oversized strokes get refused early.

All 19 pass, and the evaluators draw identical bytes with strokes included. Next, I7's documentation and its `raster-strokes.lisp` example.

Next, the strokes section of chapter 19:

Now the example, which draws the three joins and the three caps:

The render produced only 8 bytes, so something errored. Printing the session's output:

Two-list `for-each` isn't supported in this runtime, so I'll pair the lists by hand:

The sheet shows each join (miter, round, bevel) and each cap (butt, round, square), ending at the guides. I'll register the example and add its check beside raster-tile's:

Both pass. Checking the background run:

Still running. Meanwhile, I'm marking I7 done in AGENTS.md and TODO.md and regenerating:

The spread `map` entries confuse type inference, so I'll write those four cases out:

That run began before the I7 changes, so its results would be stale. I'll stop it and start a fresh run of the same modules:

The fresh run writes to a file, so I can read results per module as they arrive:

While that runs, I'm reading I8's checklist and the SVG design:

I8 is a big step, so I'll start with the read-only `/usr/images` folder, copying how `/usr/sounds` is seeded:

I'm writing the first `/usr/images` sample, an Inkscape-style JRPG tile sheet with layers, editor metadata, relative paths, merged styles and an unused gradient, so it covers the subset's real-world cases.

Next, the validator. Checking how `xml-read` names elements in a mapped namespace and how `sfx-load` reads files:

Elements read as `svg:rect` and attributes stay plain. The design calls for the CSS named colors, so I'm checking whether wdos already has a table of them:

No table exists, so I'll write the 148 CSS named colors into the library. First, how one library requires another:

Inside a library, `(require ...)` after the declaration brings in the other libraries. Now the validator, `lib/svg.lisp`:

Before testing, two fixes: `%svg-lengths` uses a two-list `map`, which neither evaluator supports, and I'll avoid `cond`'s `=>` to be safe.

Nothing printed after the second line. I'll narrow it down with smaller steps:

A tiny document validates. The full sheet is probably too long for one typed line, so I'll seed it as a file and use `svg-load`:

Validation works on the real sheet, with relative, `S`, `T` and arc data made absolute. One fix: `%svg-fail` used a three-argument `apply`.

`/usr/images` is seeded in both evaluators and read-only. (The `cadr` error was a slip in my probe.) Next, the existing Inkscape fixture, since I8 asks for real Inkscape files:

Both fixtures make good refusal cases: the Inkscape file has a `text`, and the Illustrator file has a `style` element and a `use`. Writing `tools/paces-svg.mjs`:

Graphics, cog, color, raster and pwa pass, but the wasm module printed nothing and the compiled pong and tetris launch checks did not finish. I'm rerunning those two checks alone to see whether it was load.

Alone, all five pass, so the failures were load from my concurrent runs. Next the new SVG paces, and the wasm module, which didn't report:

Four fixes are in: the test's node indices were off by one, overriding declarations keep their property's first position, shapes now check children for animation elements, and the path-command bound test gets split across three paths because xml-read's attribute limit hit first.

All three are test-side: a regex anchor, asking for a style the element doesn't have, and the position is "past the end", character 8.

Again test-side: the unused `xml-write` binding needs the namespace list, and 13 is the correct one-based position of the bad flag.

All 12 pass. Next, I8's documentation. First, the printing-example convention:

It prints what it says first time. Now chapter 20's I8 part: loading, the subset, the normalized form and refusals.

The loading example still has a placeholder line. Replacing it, then adding chapter 20's check to `paces-svg.mjs`, as chapter 19 has:

Both evaluators print what chapter 20 shows. Next, the "SVG graphics" documentation section, generated from the docstrings. The generator script handles any library, so I can rerun it in I9:

The docstring sends readers to the design doc rather than the manual, so I'll point it at chapter 20, then rebuild the compiler, since `runtime.lisp` changed:

Now AGENTS.md and TODO.md for I8:

I6, I7 and I8 are done and uncommitted. Before committing, I'm running every affected module in one background run, with nothing else competing for the CPU:

I'm drafting the I9 renderer in the scratchpad while the tests run, mapping svg.md onto the raster library.

The service worker's cache version no longer matches its precached files. Checking how the check computes it:

The cache version is stale because I changed files after the last `npm run shell`. Rebuilding it, then rerunning the modules:

While that runs, I'm tidying the draft's `'id` handling into a simpler form. Each draw carries the remaining line from the root to the chosen node, or `#f` to draw everything:

The run is still going. I'll integrate this once it finishes and I've committed.

While the run finishes, I'm writing the second `/usr/images` sample for I9: a slime with four walk frames as Inkscape layers, with all but the first hidden.

That new file would break the inventory check if the svg module hasn't run yet, so I'll park it in the scratchpad until the run ends:

The svg module hasn't run yet, so parking it was right. Meanwhile, I'm drafting I9's paces in the scratchpad:

Still running. Next I'm drafting the two I9 examples, so I'm checking the sprite API in an existing example:

I'll write both examples in the scratchpad too, since a new file in `docs/examples` would break the running examples check:

Raster, svg, application, examples and wasm remain, about seven minutes. Meanwhile, the rendering section for chapter 20:

While raster runs, I'm reading the I5 standalone-application check to model I9's on it:

Standalone applications are seeded with the library alone, with no `/usr/sounds` or `/usr/images`. Checking which hosts build that seed:

Raster passed. Svg, application, examples and wasm are left. Everything I could draft outside the repo is drafted, so I'll wait for the run.

The run stopped at the application module's symlink check, which fails on this machine without developer mode, as before. So examples and wasm didn't run. Running those two now:

The wasm module's documentation-parity check never loads the new optional libraries (xml since I2, plus raster and svg). I'm adding them to its optional list and to the compiled side's names:

The reference also binds every library-qualified name (`raster:...`) and the record type `<raster>`. Neither is public, so I'll teach `isPublic` to skip both:

Wasm documentation parity passes now; it had been failing since I2's `xml` library. Next, the commits. Checking what's changed:

These files span I6, I7 and I8, and splitting them would leave intermediate commits with mismatched generated files, so I'm making one combined commit and noting that in the message.

Committed as 6f807af. Starting I9, rendering. First, the TODO's definition for it:

Applications seed only the library, so first I'll see whether `/usr/sounds` reaches them at all:

Applications don't get `/usr/images` yet, so I'm seeding it in the application page and in the test host, the same way the library goes:

Packaged apps need the images too, so `package-app.mjs` will carry `assets/images` and the page will download them:

Now the renderer goes into `lib/svg.lisp`, with the second sample image and its inventory entry:

Checking how the validator stores each property, so the renderer reads them correctly:

The draft matches the stored forms. I'm adding it to `lib/svg.lisp` and exporting the two new procedures, with polylines of fewer than two points drawing nothing, as SVG says:

The renderer was right: with `xMidYMax` the band covers rows 10 to 19, so row 14 is red. I'm correcting the expectation:

I9's rendering checks pass in both evaluators, refusals included. Next, chapter 20's drawing section goes in before Bounds; I'll correct its printed values from what the check reports:

The slime's top is a curve, so the top-row pixels are only partly covered (241). Booleans make the example's point more plainly than exact alphas:

Passes. The seam advice claims `jrpg-tiles.svg` follows all three practices, so I'm checking that:

Its backgrounds fill each tile and draw with `crispEdges`. Rendering at a whole multiple is the program's part, so I'm making the wording say exactly that:

Seeding the graphics prompt with xml, svg and `/usr/images`, then adding checks for the two examples, modeled on I6's:

Both examples run in both evaluators and release everything. Registering them, then the standalone application check:

Now the standalone application check, after I5's: it requires the three libraries, renders a `/usr/images` frame into a sprite and exits cleanly.

That placeholder assertion line is junk. Replacing it with a real one, modeled on how line 362 inspects a sprite layer:

The application check passes. Next is the desktop check in `tools/tauri-check.mjs`. Reading I5's version:

The desktop window embeds the built site, which carries `assets/images` since I8. Adding the window check after I5's:

While the desktop app rebuilds, I'll regenerate the documentation entries, glossary and extension data for the two new procedures:

Next, a name-clash check: the new names against the compiler sources, and against svg.lisp's own earlier definitions:

No clashes. Recording I9 in AGENTS.md and TODO.md:

The desktop box is ticked ahead of its run; I'll confirm before committing. Rebuilding the shell's cache version for the new files:

The desktop build succeeded. Running the window check:

The desktop check passes, 29/29 with the new svg check. Now the full module run, in the background:

While the modules run, I'm reading I10 and I11 to plan what comes next:

Before I10, finding the side-by-side check the TODO cites, from the documentation refresh for chapters 9 to 11:

Chapters 18 to 20 each have a pace that types their examples into both evaluators. Checking whether chapter 12's Track I additions are covered too:

The module run should be nearly done. Checking it:

Still early. Meanwhile, reading chapter 12's two Track I sections for I10's side-by-side check:

Chapter 12's I2 block draws onto a pixel layer, so for I10 I'll compare both evaluators' layer pixels directly. Next, F8's demo, the model for I10's JRPG scene:

Layers 0 to 2 sit in front of the console, and lower numbers draw nearer the front. So the scene puts tiles on layer 1 and the slime on layer 0. Checking the run:

Graphics runs first, about 80 seconds. Meanwhile I'm drafting the JRPG scene in the scratchpad:

Now chapter 12's I5 block, to type it whole:

I'll draft the chapter 12 side-by-side check: each Track I block typed form by form into both evaluators, then the pixel layers compared byte for byte:

Graphics passed, 139/139. Waiting for the rest:

Everything passes except the application module's symlink check. Confirming that failure is the usual missing symlink permission, not something new:

The symlink failure is environmental (EPERM, no Windows developer mode), and wasm documentation parity passes 5/5. Committing I9:

Committed as 8684431. On to I10, the whole-track check:

The parity check passes: chapter 12's Track I examples draw identical pixel layers in both evaluators. Next, the JRPG scene:

The reference evaluator journals every call while one typed line runs, and 40 frames exceeds its 256-call budget. Shortening the scene to 20 frames, with the slime stepping twice as far each frame:

Still refused, this time during load. I'll find what raises it, to see what the budget counts:

The budget runs out at a bitmap operation, which may be the cleanup at the end. To find how far the line gets, I'll try a 5-frame version:

Five frames fit. Each frame costs several journaled calls, so I'll set the sprite's image only on the frames where it changes, then find the most frames that fit:

Even 12 frames don't fit, so frames cost more than I estimated. Narrowing it down:

Ten frames fit and twelve don't, so each frame costs about ten journaled calls. I'll keep ten frames with a 28-pixel step, so the slime still crosses the map, and say why in the header:

Both pass. But the pace collects the slime's positions without checking them, so I'm adding an assertion that it was seen in at least two places:

Nothing observed: the test kept the display object from before the mode change. Looking it up on each poll instead:

The slime is now seen walking, in steps of 28, in both evaluators. Next, the wdos skill, which each F step updated:

Before the full run, the shell's cache version, since `sw.js` gained the scene:

The extension check passes, but no pace module seems to run it. Checking the module list:

The extension's `--check` isn't in any pace, and I10 asks for it in one run, so I'm adding it to `paces-vscode-ext.mjs`:

That failure is the known environmental symlink EPERM (no Windows developer mode). Now one full `npm run paces` run, in the background:

While it runs, I'm reading how finished tracks move to DONE.md:

The run stopped after 34 modules, at a ZIP failure. Reading the failure and how the run ended:

Same environmental symlink EPERM, but the runner stops at the first failing module. Checking for a keep-going option:

A single `npm run paces` can't finish on this laptop, since three modules need Windows developer mode for their symlink checks. I'll run each remaining module after zip individually so the other checks still execute.

That will take about 40 minutes, mostly wasm. Meanwhile, checking that no pace reads TODO.md or DONE.md before I edit them:

Those are only comments, so TODO.md is safe to edit. Checking for open boxes in I1–I9:

The only open item in I1–I9 is a compiled-runtime internal-define bug that belongs to I11, so I'm moving it there and ticking I10's first, second and fourth boxes while the third waits on the run.

A short AGENTS.md note for I10 too:

Seven `cli` failures are new and may be mine: in I8, `src/node/script.mjs` began reading `/usr/images` from the checkout. Reading the error:

The failures look Windows-specific (POSIX exec errors, a filename with quotes, symlink and signal issues), so I'm running the cli module at the pre-Track I commit in a throwaway worktree to see if they predate it.

The same seven fail before Track I, so they're pre-existing Windows failures, not mine. Removing the throwaway worktree:

Only wasm, vscode-ext and tauri-env remain; wasm alone takes about 20 minutes.

All 1,406 checks passed except 10 environmental failures that predate Track I, and every Track I check passed. I'm leaving the third I10 box open, since it needs a passing `npm run paces` run this laptop can't produce, and I'll record why in DONE.md.

I've taken Track I as far as this laptop allows. I1–I9 are done, and so is all of I10 except one box: a single passing `npm run paces` run. Three local commits went onto `track-i` this stretch, nothing pushed.

- **6f807af — I6, I7 and I8 together.** These share `lib/raster.lisp`, the documentation sections, the compiled runtime and the service worker's cache version. Separate commits wouldn't each rebuild cleanly, so I made one.
  - **I6:** `(require 'raster)`, anti-aliased paths, transforms and fills.
  - **I7:** strokes with joins, caps and a miter limit.
  - **I8:** `(require 'svg)` reads SVG files and refuses anything outside the subset, plus a read-only `/usr/images` and chapter 20.
  - The wasm documentation check had been failing since I2 because it never loaded the new libraries; this commit fixes it.
- **8684431 — I9:** `svg-render` and `svg->image` draw SVG files into images. `'id` picks one layer or animation frame, even one Inkscape hid, and `'view-box` picks one tile of a sheet.
  - New in `/usr/images`: `slime-walk.svg`, four walk frames as layers.
  - Standalone applications now get `/usr/images` too.
  - Two new examples: `svg-tiles.lisp` and `svg-sprites.lisp`. It passed the real desktop window check, 29/29.
- **623dc9d — I10:**
  - Chapter 12's Track I examples draw identical pixels in both evaluators.
  - New example `jrpg-scene.lisp`: a tile map with a slime walking the path, every picture rendered from `/usr/images` when it loads, checked in both evaluators.
  - The VS Code extension's data check now runs in the paces, and the wdos skill points to chapters 18 to 20.

**What's still open:**
- **The `npm run paces` box.** It can't pass on this laptop. Every module ran: 1,406 checks passed, every Track I check among them, and 10 failed. All 10 fail on this machine regardless of Track I: three need symlink permission (Windows developer mode), and seven are Unix-only command-line checks that fail the same way on the commit before Track I. Moving the track to DONE.md waits on one clean run on Linux or in CI. TODO.md records all this.
- **The JRPG scene is only ten frames.** The reference evaluator allows 256 recorded calls per typed line, and each frame costs about ten.
- **The compiled runtime bug** (a `define` inside a named-`let` body) moved to I11, the "Later" list. It isn't Track I's own work.