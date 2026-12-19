# ZIP standard library

## Current status: safe fresh-directory extraction

The public contract, bounded binary reader and ZIP inventory parser are implemented
and tested in both wdos evaluators. `unzip` now checks the end record, central
directory, local headers, payload extents and ordinary data descriptors.
Public `unzip` now extracts ordinary files/directories, with stored payloads,
raw DEFLATE, CRC-32 and size validation. It preflights the whole output tree,
requires host-attested storage, and reserves a new destination. It returns the
absolute destination only after all ports close and its incomplete marker is
removed. **The optimized automated full-archive release gate passes, and a
standard-library entry is now shipped in wdos.** Native Tauri/UI certification
and controlled repeat performance measurements remain separate.

Requiring the library does not download anything or run an extraction:

```lisp
(require 'zip)
(unzip "/home/wordnet.zip")
(unzip "/home/wordnet.zip" "/home/wordnet-source")
```

wdos is authoritative: the entry is `lib/zip.lisp`, the implementation is
`lib/zip/`, and callers use `(require 'zip)`. There is no vendor sync or
dependency on lisp-wdos. Tests live in `tests/zip/`, independent fixtures and
launchers in `tools/zip/`; release checks fingerprint the current sources.
`lisp-wdos` now requires the standard library for its dataset importer.
Generic unzip always checks every archive member.

Malformed/unsafe inventories are refused before creating the destination.
Payload/I/O failures after reservation retain a partial directory and report it.
The default example creates `/home/wordnet/wordnet/...` because the upstream ZIP
already contains a top-level `wordnet/` directory.

## Public contract

`(unzip source-path [destination-folder])` takes one or two nonempty strings.

- **Source:** an existing, readable ordinary local file. No URL, `/dev` stream,
  automatic download or text decoding. `wget` is a separate step.
- **Paths:** `/`-separated virtual paths. Both relative arguments resolve against
  `current-directory`, even when called from a loaded script elsewhere.
  Leading `~` and `~/` mean virtual `/home`; `~name` and embedded tildes remain
  literal. Normalize repeated slashes, `.` and `..` without climbing above `/`.
  Preserve case and Unicode scalar characters.
- **Portable spelling:** reject colons, backslashes, control characters and
  invalid Unicode scalars. Thus drive paths, URIs and UNC spellings are not
  accepted. Validate every original component before normalization, with the
  VFS's 255-UTF-8-byte component limit. The host may impose further path limits.
- **Destination:** a new folder under `/home`, `/tmp` or mounted `/mnt/host`.
  Its parent must already exist. Refuse existing files **and** directories,
  including empty directories. Never merge, overwrite, choose a numbered
  alternative automatically, or replace/contain the source.
- **No caller-state changes:** do not change the current directory or mutate
  caller strings. The initial path preflight probes binary readability; the
  inventory/tree preflight then reads the source without creating output.

When the destination is omitted, derive its name from the **normalized source
basename**, but place it in the **current directory**, not beside the source:

| Source basename | Default folder name |
| --- | --- |
| `wordnet.zip` | `wordnet` |
| `MODEL.ZIP` | `MODEL` |
| `archive.zip.zip` | `archive.zip` |
| `bundle` | `bundle-extracted` |
| `.hidden` | `.hidden-extracted` |
| `.zip` / `.ZIP` | `archive-extracted` |
| `~.zip` | `~` (literal folder name, not home expansion) |

Only the final `.zip` suffix is removed, case-insensitively; the remaining name
is not folded. Derived names must pass the same component checks. An explicit
destination avoids default-name collisions.

### Success and errors

The implementation returns the normalized absolute destination
only after every entry validates and all ports close. It will use ordinary wdos
error objects, with messages prefixed `unzip:` and relevant paths as irritants.
Argument/path errors precede archive processing. Missing/unreadable sources,
directory/device sources, occupied targets, source/destination containment,
non-writable namespaces and missing destination parents are refused.

Argument, inventory, tree and storage-policy refusals leave output untouched.
Failures after reservation retain a partial fresh destination: **its existence
does not imply success**. The tool reports that path, closes ports on unwind,
preserves existing user files, and never activates datasets or recursively
erases user paths.
No atomic-rename, exclusive-file-create, competing-writer or power-loss guarantee
is claimed. No competing external tree writers/remounts are supported.

The reserved root initially contains `.wdos-unzip-incomplete`, an ASCII warning
file deleted only after complete validation and closure. ZIP entries cannot use
that top-level name. Marker presence means incomplete output; **absence alone is
not proof of success**, since a reservation/marker write or power failure can
stop earlier. Use the procedure's successful return, not directory existence.
Even a failed marker write or reservation may leave a directory; no cleanup is
attempted automatically.

## Inventory parser and bounded forward reads

There is no public seek API to depend on. The parser uses three forward passes:

1. Read to EOF while retaining a bounded rolling tail, and locate the ordinary
   end-of-central-directory record. Its comment must finish at EOF.
2. Reopen, skip to the directory, and read a bounded entry inventory.
3. Reopen and validate local headers/payload extents in increasing local-offset
   order, including signed and unsigned data descriptors.

Normal archives are read completely three times, but never held as a whole ZIP
in Lisp memory. The rolling chunk window retains at most 65577 bytes plus one
4096-byte chunk; materializing the final tail temporarily adds another bounded
bytevector (the extra 20 bytes detect a ZIP64 locator even with a maximum comment).
The directory record objects and filenames have separate bounds.
The source **must remain unchanged** across passes; EOF growth/truncation is
detected, but this is not an atomic filesystem snapshot.

Current internal limits are 64 MiB of archive bytes, 4096 entries, 8 MiB of
serialized central directory, 1024 bytes per entry name, the ZIP-format 65535-byte
comment/extra-field lengths, and eight plausible end-record candidates. These
bound input/metadata; they are not a measured whole-VM heap limit.

Inventory v1:

- Supports methods 0 and 8 as metadata, ordinary bit-3 data descriptors with
  or without a signature, and central records whose order differs from local
  file order. Descriptor extent disambiguates a CRC equal to its signature.
- Validates local/central names, flags, versions, sizes and CRC fields, as well
  as physical payload extents. Descriptor CRC/size fields must match the
  inventory. **These comparisons do not verify the payload CRC or DEFLATE stream.**
- Bounds variable fields and validates extra-field framing; rejects ZIP64/AES
  extra fields, encryption, split archives, unsupported versions/flags/methods,
  overlapping/duplicate local offsets and unexplained gaps.
- Requires local records to start at byte zero and end exactly at the central
  directory. Prepended/self-extracting data, digital-signature/gap layouts and
  unexplained trailing bytes are deliberately unsupported.
- Uses complete candidate validation, not a bare signature search, so false end
  records inside comments cannot mask the real directory. Adversarial comments
  exceeding the candidate budget are refused.
- Currently accepts **printable ASCII entry names only**, including when the
  UTF-8 flag is set. Strict UTF-8/CP437 filename decoding remains later work.
  Inventory names/attributes are data, not permission to write those paths:
  entry traversal, symlink and output-containment checks remain phase 4.

Private `%zip-inventory` and record accessors remain implementation/test APIs,
not additional stable public entry points.

## Safe output trees and storage policy

Before reserving anything, v1 rejects absolute/drive/UNC paths, backslashes,
colons, empty/repeated-slash components, `.`/`..`, Windows device names and
trailing-dot/space aliases. It rejects duplicate paths, case-only aliases,
file/directory conflicts, known link/special/reparse attributes, nonempty
directory records, unsupported creator attributes and marker-name collisions.
Case is preserved; portable v1 deliberately refuses case-only aliases even on
case-sensitive disks. Only plain files/directories are created—no permissions,
ownership, timestamps, links or executable state are restored.

After reservation, only exact-spelling directories created by this operation
are reused. Each file target is checked again before opening. Unexpected
existing/aliased descendants fail rather than merge. A later explicit directory
record may reuse a matching implicit parent from the validated plan.

This requires wdos's **`filesystem-safe-extraction?`** query. Known Memory/OPFS
providers and explicitly attested confined Host bridges are supported. Unknown
providers/bridges and trees containing nested VFS mounts refuse before creation.
The Tauri scoped-path resolver now checks dangling symlinks; Node's scoped disk
rejects symlink traversal. Host empty create/truncate commits were fixed so empty
extracted files are not omitted. Rebuild the wdos desktop app to include those
native/host changes; older runtimes fail closed without the capability query.

Attestation is not OS write permission, an atomic snapshot or hostile-race
protection. The source/tree must stay unchanged except for this operation;
arbitrary custom providers cannot merely be assumed safe. OPFS directory
creation is not an exclusive reservation against competing programs.

Full milestones are in [`../TODO.md`](../TODO.md). Unicode/CP437 filename support,
the release gate and bulk-performance work remain pending. Upstream conversion,
pickle interpretation and dataset activation are never automatic.

### Limits and progress

Public parameters share the codec/inventory limits; values must be positive
exact integers. Raise them deliberately, not to bypass path or storage checks.

| Parameter | Default |
| --- | --- |
| `unzip-archive-limit` | 64 MiB input |
| `unzip-entry-limit` | 4096 entries |
| `unzip-inventory-limit` | 8 MiB serialized directory |
| `unzip-name-limit` | 1024 header-name bytes (ASCII only) |
| `unzip-path-limit` | 255 UTF-8 bytes per complete output/marker path |
| `unzip-depth-limit` | 32 entry components |
| `unzip-node-limit` | 16384 planned archive nodes, including implicit parents |
| `unzip-plan-limit` | 8 MiB of logical planned path bytes |
| `unzip-file-limit` | 64 MiB per expanded entry |
| `unzip-total-limit` | 256 MiB total expanded output |
| `unzip-progress` | `#t` |

Defaults intentionally keep paths within both evaluators' path arenas. Increasing
them cannot remove provider/VM limits. Plan/node bounds are not a measured
whole-process heap cap. Actual output is checked during decoding as well as
against metadata before any output creation; ratio checks are not substituted
for byte limits.

Progress uses one updating console line: inspection, current basename, a written
byte percentage/bar, and `ok` entry counts. Bytes written are not necessarily
CRC-verified yet; `ok` advances after CRC/descriptor checks and output closure.
Only whole-operation success shows `100% done`. Body repaints are throttled to
100 ms, lifecycle states are immediate, narrow windows clip, and colors/inverse/
cursor settings are not changed. Headless hosts without console drawing stay
quiet. To opt out:

```lisp
(require 'zip)
(parameterize ((unzip-progress #f))
  (unzip "/home/wordnet.zip" "/home/wordnet-source"))
```

Compiled Host+C enters the debugger: `continue` resumes the existing read/scope
without duplicate writes; `abort` closes extraction ports and retains partial
output/marker. Both paths are tested during a suspended binary read. The reference
kernel has no resumable debugger and does **not** support Host+C cancellation of
an ordinary pending file read. Use the compiled evaluator for interruptible
native/large extraction; reference time/replay limits remain relevant.

## Payload codecs and CRC-32

The private `%zip-read-payloads inventory on-entry` pipeline calls
`on-entry(entry, decode)`. The caller must invoke `decode(sink)` exactly once;
`sink` receives owned bytevectors of at most 4096 bytes. Callers choose/manage
their own output ports, not paths derived from untrusted archive names.
Omitted, repeated, failed or callback-suppressed decoding cannot return success.

This adds one forward pass after the three-pass inventory. Local headers and
descriptors are checked again, and source closure/EOF must succeed before the
pipeline returns its verified uncompressed total. The source must stay immutable.

- Stored ZIP entries stream directly; method 8 decodes **raw DEFLATE only**.
- DEFLATE supports stored, fixed and dynamic blocks, all three code-length
  repeat symbols, overlapping copies and a 32 KiB sliding window across blocks.
- Canonical tree validation rejects oversubscription, invalid incomplete trees,
  missing end symbols, repeat overruns and reserved symbols. Valid single-bit
  literal/distance trees and an unused empty distance tree are deliberate cases.
- Input reads cannot cross the declared compressed extent. The final block must
  finish there; ordinary unused bits in the last byte are allowed, extra whole
  bytes are not. Gzip/zlib wrappers are not accepted as raw DEFLATE.
- Actual output size and unsigned CRC-32 must match the inventory. Output is
  bounded by declared sizes and private defaults of 64 MiB/entry and 256 MiB total,
  checked before effects and again while emitting bytes.
- CRC is incremental over octets. A lazily built byte-XOR table and two 16-bit
  limbs avoid requiring native bitwise operations or text transcoding.

Only bounded windows/chunks are retained by the codec, but a caller retaining
chunks owns that additional memory. Full chunks can reach a sink **before a late
CRC/size error**; the final partial chunk is withheld until validation.
Caller-created files may therefore be partial. CRC detects corruption, not a
trusted publisher. Do not activate data until the whole pipeline returns.

The codec tests use numbered caller-selected paths. Public `unzip` connects this
pipeline to the separately validated/reserved safe output tree.

## Layout and validation

| Path | Role |
| --- | --- |
| `lib/zip.lisp` | Optional `(require 'zip)` standard-library entry |
| `lib/zip/zip.lisp` | Public extraction and private read-only preparation |
| `lib/zip/reader.lisp` | Short-read-safe exact reads, skips, unsigned fields and rolling tail |
| `lib/zip/inventory.lisp` | End record, central/local inventory and descriptor checks |
| `lib/zip/crc32.lisp` | Incremental unsigned octet CRC-32, lazy XOR/CRC tables |
| `lib/zip/native.lisp` | Scoped host codec and short-read chunk assembly |
| `lib/zip/inflate.lisp` | Bounded raw DEFLATE, output window/chunks and CRC/size checks |
| `lib/zip/payload.lisp` | Revalidated forward payload pass with caller-owned sinks |
| `lib/zip/safe.lisp` | Whole-tree path/attribute/collision/limit/storage preflight |
| `lib/zip/progress.lisp` | Throttled console status with written/checked counts |
| `tests/zip/contract-tests.lisp` | Contract/path/refusal assertions in Lisp |
| `tests/zip/inventory-tests.lisp` | Reader, inventory, corruption and limit assertions |
| `tests/zip/payload-tests.lisp` | Codecs, CRC, malformed streams, ownership and sink contracts |
| `tests/zip/extraction-tests.lisp` | Public extraction/refusal/partial-output assertions |
| `tests/zip/examples/contract-demo.lisp` | Isolated fixture extraction example |
| `docs/examples/zip-local.lisp` | Finite offline ZIP creation/extraction example |
| `docs/examples/zip-download.lisp` | Desktop `wget` followed by `unzip`, no network on load |
| `tools/zip/run-tests.mjs` | Isolated wdos filesystem and both-evaluator launcher |
| `tools/zip/make-fixtures.py` | Independent Python `zipfile`/`struct` fixture generator |
| `tools/zip/inventory-fixtures.json` | Committed generated archives and metadata oracles |
| `tools/zip/make-payload-fixtures.py` | Independent handcrafted raw streams checked by zlib/zipfile |
| `tools/zip/payload-fixtures.json` | CRC vectors and valid/invalid codec fixtures |
| `tools/zip/make-extraction-fixtures.py` | Independent safe/unsafe tree archives |
| `tools/zip/run-filesystem-tests.mjs` | Capability, alias, native Node disk and console-cell tests |
| `tools/zip/run-interruption-tests.mjs` | Compiled debugger continue/abort while binary input waits |
| `tools/zip/release-check.mjs` | Explicit pins/member/license checks and automated full-archive gate |
| `tools/zip/release-pins.json` | Independent pinned archive and notice metadata, no sibling dependency |

From the project root:

```sh
node tools/zip/run-tests.mjs
node tools/zip/run-tests.mjs --reference
node tools/zip/run-tests.mjs --compiled
node tools/zip/run-tests.mjs --demo
node tools/zip/run-tests.mjs --contract
node tools/zip/run-tests.mjs --inventory
node tools/zip/run-tests.mjs --payload
node tools/zip/run-tests.mjs --extract
node tools/zip/run-tests.mjs --download-demo
node tools/zip/run-filesystem-tests.mjs
node tools/zip/run-interruption-tests.mjs
python3 tools/zip/make-fixtures.py --check
python3 tools/zip/make-payload-fixtures.py --check
python3 tools/zip/make-extraction-fixtures.py --check
```

The routine gates also run through `npm run paces -- --module zip --module zip-library`.
The user-facing examples and full API guide are in
[manual chapter 3](manual/03-files-and-directories.md#extracting-zip-archives).

These ZIP launchers now use this authoritative wdos checkout. The sibling
lisp-wdos NLP launchers can select it with `WDOS_ROOT`; their default is the
adjacent wdos repository.
Routine tests use committed independent fixtures and need no public network,
Python or native ZIP executable. They include short reads, empty archives,
binary payloads/comments, maximum-length comments, plausible false end records,
reordered directory entries, both descriptor forms, corruption, unsupported
features and resource limits. Python is only needed to regenerate/check fixtures
or run the optional real-archive oracle below.

The unsigned-descriptor CRC/signature fixture deliberately has a wrong payload
CRC: inventory accepts its metadata, while payload validation must reject it. False
comment signatures expose a limitation in Python's own reader; their entry
oracles are obtained before an equal-length comment substitution. These
exceptions are recorded in the generated fixture metadata.

The launcher checks source bytes, directory listings, binary-handle closure and
cached `require`. It also supports an optional independent local-archive check:

```sh
node tools/zip/run-tests.mjs --inventory --compiled --archive wordnet.zip
node tools/zip/run-tests.mjs --payload --compiled --archive wordnet.zip --member wordnet/index.adv
node tools/zip/run-tests.mjs --payload --compiled --archive wordnet.zip --member wordnet/index.adv --verify-only
```

The downloaded pinned WordNet archive has 19 entries and SHA-256
`cbda5ea6eef7f36a97a43d4a75f85e07fccbb4f23657d27b4ccbc93e2646ab59`.
Its inventory matched Python's entry metadata, with 32326800 bytes read across
three opens. Observed complete fixture-plus-WordNet test runs took roughly
4–6 seconds; this is not an isolated extraction or heap benchmark.
The compiled evaluator is the immediate large-archive target; reference
time/replay limits remain relevant, especially with asynchronous storage.
A standard-library wdos wrapper is deferred until actual extraction passes.

Phase 5's current evidence, reproducible gate commands and measurement scope are
in [`RELEASE.md`](RELEASE.md). Full-archive tests now accept `--timeout-ms` (up to
600000) and `--measure`; normal real-archive writes are separate from forced
short-write fixtures. Reports never publish or activate datasets.

`--member` preserves one member's original compressed bytes/CRC in a small
synthetic ordinary ZIP, so it tests the real codec without claiming full original
archive extraction. The WordNet `index.adv` member (162816 bytes) passes compiled
CRC and byte-for-byte output checks. `--verify-only` sends that archive's decoded
bytes to a counting sink instead of creating files; other small fixtures still
exercise binary writes. `--extract` exercises the public safe tree; it does not
disable the documented limits or competing-writer restrictions.

Early full WordNet runs exceeded their budgets, including a ten-minute run
affected by incorrect forced-short-write matching. After correcting the harness,
full public extraction passes: all 19 entries / 36353991 expanded bytes match
the independent byte oracle. The complete test run took about 7 min 10 s and
peaked at about 730 MiB whole-harness RSS. Corrected English POS passes in about
70 s with about 393 MiB peak RSS.
Profile CRC/Huffman/per-byte dispatch and output costs before promising practical
large-archive speed; no extraction-time or whole-VM heap guarantee is made.
