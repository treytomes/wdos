# Bounded raw DEFLATE and CRC device

`/dev/inflate` provides ephemeral, per-Host streaming payload decoding for ZIP
clients. It supports ZIP methods 0 (stored) and 8 (RFC1951 raw DEFLATE). It is
JavaScript with typed buffers, available to Node, browsers and desktop hosts,
without a native bridge, codec dependency or Wasm ABI change.

It does **not** parse archive names or create files. ZIP inventory, path/attribute
policy, extraction-tree attestation, descriptors, source closure, progress and
incomplete markers remain the client's responsibility.

## Protocol

1. Open `clone` for binary input and keep it open. Read its decimal ASCII session
   ID, without a newline. A reference text input file is eager and unsuitable
   for retaining this session.
2. Write one 20-byte little-endian configuration to `<id>/config`: five unsigned
   words, `method`, `compressed bytes`, `expanded bytes`, `CRC-32`, `output limit`.
   Configuration validates before creating a decoder. Invalid writes have no
   effects and can be retried; a successful configuration cannot be replaced.
3. Keep `<id>/data` open for binary output and `<id>/output` for binary input.
   Feed compressed bytes, then drain output until a zero-length read. Multiple
   small writes are permitted before draining (VM writes may be subdivided).
   **A zero-length output read is a feed/drain boundary, not final EOF.**
4. After feeding the entire declared extent and draining again, read `<id>/status`.
   Only `done` certifies completion. `need-input` is not success; `failed` is
   permanent. `<id>/error` supplies a bounded diagnostic after a decode failure.
5. Close all handles on normal return and unwind. The last close destroys the
   session. IDs are not reused within the same provider. Other Hosts cannot
   access the session, even when they share storage. Halt closes the Host's ports.

One writer and one reader are allowed per session; no seek/reset. A session
retains at most 64KiB queued input, a 32KiB history, bounded Huffman arrays and
two 4KiB output chunks (decoder plus pending delivery), plus scalar state.
There are at most 16 sessions and 256 total provider handles. The input and output
extents are at most 2147483647 bytes. The caller still owns its source/output
storage; these bounds are not whole-VM memory limits.

The decoder validates stored block complements, complete canonical Huffman trees
(with RFC single-symbol/unused-distance exceptions), reserved codes, history
distances, expanded count and CRC. It consumes exactly the compressed extent;
extra bytes are refused, while unused bits in the final byte are padding.
The final partial output chunk is withheld until size/CRC checks succeed.
Previously published full chunks are not rolled back after late failures.

Decode errors latch permanently. Clients must not resume a failed session or
silently switch to a portable decoder after effects. `createRoot({inflate:false})`
omits the device for portable-client tests.

## Geometric filesystem storage

Memory and whole-file Host providers now grow backing capacity geometrically.
Their `data` views retain the **logical** file length. Reads, end-relative seek,
images and bridge commits see only that view, not unused capacity; extension
zero-fills gaps and truncate discards the old storage. This removes repeated
whole-file copying during 4KiB extraction writes without changing close/commit
semantics. It does not make the desktop bridge itself a streaming disk API.

## Checks

`npm run paces -- --module inflate` uses Node zlib as an independent oracle for
stored/fixed/dynamic streams, empty inputs, all octets, million-byte inputs and
overlapping history. It checks malformed streams, CRC/count/extent refusals,
ownership, session caps/isolation and short I/O in both VMs, plus provider
logical-length/zero-gap/truncate and Host-commit regressions.
wdos's authoritative `tools/zip/` suites cover archive safety, pending replay,
compiled continue/abort and full pinned archive comparisons. Dataset conversion
and installed-output oracles remain in the sibling `lisp-wdos` importer tests.
