# Private development-preview PNG cache

In a trusted local project, opt in through `wdos.project.json`:

```json
{
  "format": 1,
  "previewCache": { "directory": "cache", "maxBytes": 33554432 }
}
```

The extension routes direct-child PNGs under `/home/cache` to its workspace
`storageUri`, partitioned by canonical source root, directory and storage format.
It **never creates or writes a physical project `cache` directory**. Source
elsewhere remains read-only. Valid private PNGs shadow read-only source seeds;
invalid private entries are discarded, and a seed can reappear after removal.
Directories are virtual; nested files, traversal and reserved device names refuse.

`maxBytes` defaults to 32 MiB and accepts exact byte counts from 1 MiB through 64 MiB.
Workspace committed/staged PNG bytes are bounded to 128 MiB, with separate
entry/namespace/metadata bounds. Replacement admission counts old and new data.
Deterministic LRU eviction protects staged keys and replacement originals;
completed eviction is not rolled back by a later failed save.

Valid trusted-development configuration selects a portable PNG codec and shared
temporary admission even when storage is unavailable or a storage lease revokes.
It caps encoded PNGs at **4 MiB**, including source and `/tmp` PNG operations.
Omitted configuration, production, untrusted and nonpreview execution retain
ordinary codecs and limits. Changing configuration revokes old storage leases;
new VMs select their configuration afresh.

At most two participating PNG transactions reserve 64 MiB each before snapshots,
codec allocation or validation. This is declared resource accounting, **not RSS,
GC retention or a cross-process desktop memory guarantee**. Cancelled/unaccepted
results and uncertain cleanup stay charged. Cache chunks are at most 64 KiB and
use acknowledgement receipts; one shared metadata-only wait queue holds at most
16 descriptors. A third transaction or excess request safely refuses.

## Status and clearing

The preview toolbar reports cache availability, private hits and commits.
`wdos.previewStatus` includes a copied `cache` object:

`enabled`, `reason`, `generation`, `privateHits`, `sourceHits`, `misses`,
`commits`, `refusals`, `evictions`, `bytes`, `maxBytes`.

Counters are generation-local; restart/new panel resets them, clear does not.
Stat/list are not hits. Without a usable lease, `bytes: 0` and `maxBytes: null`
mean **usage is unavailable**, not that disk is empty.

Run **Clear Private Preview PNG Cache** (`wdos.clearPreviewCache`) for the
selected preview. Its target-bearing confirmation defaults to cancellation.
It removes private entries only; source seeds, other projects and loaded image
handles survive. The project epoch invalidates older staged writes.

PNG integrity and generic dimensions/pixel limits are checked. A well-formed
substituted image is not authenticated as the correct recipe: the application
must check its own expected dimensions and version/input key. Storage is trusted,
disposable acceleration, not a provenance oracle.

Panel disposal cancels immediately, awaits pending cache preparation and owned
cleanup, then releases the manager's panel/session reference. A failed drain
retains its cleanup record and admission for explicit retry rather than leaking
every successfully disposed panel or forgetting uncertain native resources.

Only successful atomic replacement publishes a staged PNG. Ordinary dirty close
is not a publication signal. Later cancellation cannot roll back a replacement
already issued; ordered clear/remove waits for it and then removes the result.
There is no fsync/power-loss durability promise. Unknown ownership, invalid
recovery data and uncertain cleanup fail closed. Indefinitely hung native I/O has
no bounded drain/termination/response guarantee; ordinary settled failure must
allow application refusal or regeneration without source-write fallback.

## Explicit temporary backing inventory

This is a phase-aware source audit, not a heap/RSS measurement. Bounds use
`E = 4,194,304` encoded bytes, `P = 4,194,304` RGBA bytes and
`F <= 4,198,400` filtered bytes (core pixel/axis limits). A decoded plane
retained for an unaccepted reply remains transaction-owned. Previously installed
application images and GC-retained dead locals are outside this reservation.

| Phase | Explicit backing retained by the transaction |
|---|---|
| Snapshot/encode | source snapshot `P`; encoder filtered `F`, fixed output `E`, hash positions 262,144 bytes, 50 bytes of headers/chunks |
| Host output validation | source `P`, codec output backing `E`, owned output copy `E`; portable decoder concatenated IDAT `<= E`, filtered `F`, raw `<= P`, RGBA `P` |
| Private publication | host source/output/copy plus returned host-validation RGBA `P`; broker bounded-file input `E`; broker decoder IDAT/filter/raw/RGBA `E + F + 2P` |
| Private/source read validation | broker input `E`, decoder IDAT/filter/raw/RGBA `E + F + 2P`; one result is retained for chunk delivery, not a second full-file wire string |
| Host input assembly/decode | client input `E`; core accumulated chunks `<= E`, assembled input `E`; decoder IDAT/filter/raw/RGBA `E + F + 2P`; accepted-plane copy `P` |
| Recovery | one bounded input/decoder, using the same temporary authority, before issuing cache leases |

The conservative publication envelope is `7E + F + 4P` (50,335,744 bytes);
the input envelope is no larger. Reserve a further **2 MiB** for explicit
transport/metadata backing per transaction. For one acknowledged 64 KiB chunk,
conservatively count twelve 64 KiB binary copies plus four two-byte/code-unit
base64/JSON strings (each <=174,768 bytes), sixteen 1 KiB descriptors, 64 KiB
of bounded Huffman/control metadata and 32 KiB of envelopes: <=1,600,192 bytes.
This covers either direction and a small cancellation/acknowledgement overlap,
not two independently outstanding payloads; the protocol permits only one.
These are source-audited allowances, not measured peak live-copy counts or
engine-internal IPC allocations. The resulting
source-audited envelope is below 64 MiB, even conservatively retaining the
preceding encoder hash table/filtered buffer through publication.

Cache and matching-parent source PNG messages are chunked. Ordinary source
imports still use the existing filesystem transport and are not PNG
transactions. `/tmp` uses the existing 4 MiB/file, 8 MiB combined logical
memory-provider quota, not a backing-capacity quota. A 4 MiB file can retain
7 MiB geometric backing after a 3.5 MiB allocation doubles; the general bound is
less than 8 MiB, not the 6 MiB observed for ordinary 64 KiB sequential writes.
Growth temporarily overlaps old and new arrays.
Account up to **12 MiB** for one growing transaction's provider arrays,
separately from GC-retained dead arrays. This is a different phase: `/tmp`
writes have no broker-file read/validation or private publication. Their live
source/output/copy/validation-result envelope is `4P`, plus a chunk and provider
growth (under 32 MiB with the 2 MiB allowance). Reads need at most the input
assembly/decode envelope plus 8 MiB provider capacity (under 48 MiB with that
allowance). Do not add provider growth to an unrelated private-publication phase.
Existing unrelated temporary files are baseline retained filesystem data, not
new backing attributed to this PNG transaction; the logical provider quota
still bounds their combined contents.
Disk reservations and shared temporary reservations are separate.

The encoder test records actual typed-buffer sizes for a 512×2048 fixture.
The Host/client/broker tests exercise the copies and chunk limits above.
The isolated native acceptance suite additionally uses test-only CDP debugger
capture of the actual preview adapters, then runs extra core Hosts through that
panel's real extension broker. It gates two encoders and two cache/source
decoders; checks third-job refusal before snapshot/buffering, cancelled and
unaccepted charges, source/forged-request refusals, and source-size refusal after
positive admission. The `/tmp` roundtrip uses the same profile.

This is native broker/renderer evidence, not extra independently booted VM
panels. Full simultaneous-panel/engine qualification, physical QA and native
IPC-internal/RSS measurements remain unverified. A before/after Chromium JS-heap
observation is reported separately without forced GC and is neither a peak nor
the temporary reservation. No production test global/API is shipped.

## Manual acceptance card — checker: Trey Tomes

Use a **new isolated project and VS Code profile**, not a personal game/home
folder. Extension installation and execution require separate user permission.

1. Copy `examples/preview-cache.lisp` into the new project. Add the configuration
   above. Record SHA-256 hashes of its source/configuration and any source seeds.
2. Run the file using **Run in wdos Preview**. Confirm visible opaque/translucent
   images, a usable Q key and cache `enabled: true`, two commits and no private hits.
3. Press Q, close the panel and run again **without copying PNGs**. Confirm two
   private assets load, commits remain zero and rendering/input match.
   `file-exists?` itself opens a read handle, so this example counts four private
   reads, not two.
4. Restart the panel, then close/restart the isolated VS Code instance with the
   same profile/project. Repeat the warm observations and record statistics.
5. Select **Clear Private Preview PNG Cache**. First cancel and confirm warm
   entries remain. Invoke again, check the displayed target and explicitly clear.
   Loaded images must remain usable; a fresh run regenerates two assets.
6. Confirm no physical project cache directory appeared and all original hashes
   stayed unchanged. If source seeds were present, confirm clear did not remove
   them. Record refusals/diagnostics rather than treating unavailable usage as zero.

This card is not JRPG acceptance, a performance benchmark, or native
hardware/audio certification. Automated native evidence uses a disposable
profile, the actual compiled worker/renderer and controlled frame hashes; it does
not replace the named human check.
