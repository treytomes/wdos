# Sound — finite playback, tracked voices and PCM streaming

**H1 design choices accepted, 2026-12-14. H2/H3 implemented, 2026-12-15.**
`src/fs/providers/audio.js`, `src/fs/audio-protocol.js` and
`src/os/audio-backend.js` implement the finite device/recording/native backend.
`lib/audio.lisp` provides immutable clips/getters, state/capabilities/readiness,
unspecified play/stop-all and tracked finite voice play/predicate/state/stop/gain.
H4/H7 pure synthesis and bounded H6 mono PCM streaming are implemented. See
[the streaming contract](audio-streaming.md), the two streaming examples, and
[manual chapter 14](manual/14-finite-audio.md) and the new
[finite tone](examples/audio-tone.lisp), [overlap](examples/audio-overlap.lisp)
and [status](examples/audio-status.lisp) examples, plus
[tracked control](examples/audio-voice-control.lisp) and
[bounded completion polling](examples/audio-voice-completion.lisp).

The remainder retains the accepted design contract; H2/H3 device and token
policies below are implemented. PROPOSED/UNIMPLEMENTED labels apply only to
future H4 synthesis. The remaining implementation milestones are in
[Track H](../DONE.md#track-h--sound-device-and-lisp-audio-api).
Headless recording checks prove acceptance, not autoplay permission or speakers.
Native Chromium now verifies genuine activation with no autoplay, one finite
clip's completion, eight overlapping voices, owner stop and bounded accounting.
Human listening of the direct native fixture on Linux Chromium152 passed finite
tone, eight-voice overlap, Stop and tab hide/return without restarting old sound
on 2026-12-15. The user also successfully ran `audio-overlap.lisp` in Tauri
and confirmed automatic startup activation, followed by successful
`audio-voice-control.lisp` and `audio-voice-completion.lisp` runs.
The user then passed the native five-second tone minimize/restore check,
active-voice cleanup query and fresh overlap playback: cancellation and no
restart on return are verified for that Tauri run.
The output route was Ubuntu's built-in laptop speakers; no noticeable Stop delay
was reported, not a numerical latency measurement. The initial system-sleep test
failed: the old tone resumed on wake. After adding the logind cancellation bridge,
the user retested and reported silence after wake, successful fresh overlap
playback and no system-sleep warning. The user confirmed zero active voices after
wake before fresh playback. H5 acceptance is complete for the tested
Ubuntu/Tauri and Linux Chromium152 setup. Other platforms/engines remain untested;
this is scoped human evidence,
not universal WebKit/Tauri certification.

### Master volume extension

`audio-master-volume` queries the per-Host digital gain; `set-audio-master-volume!`
sets finite0..16, default2 (twice unity), before the existing hard clamp. New sound-local
controls31/32 use version1 sixteen-byte packets with float64 gain at8. Getter
requires read authority and never opens a new writer as a capacity fallback;
it can reuse an already-owned duplex descriptor. Setter requires write authority
and validates completely before effects. Failed acquisition is diagnosed without
opening a second owner. Other device namespaces with the same numbers are unchanged.

Page backends keep the gain in their Host mixer closure, setting the existing
pre-scale to master/8; the unchanged WaveShaper maps by8 and clamps to[-1,1].
Thus attenuation happens before saturation, the default doubles unclipped sample
amplitude and boost may clip. Unity gain1 remains available; curve/media budgets
and per-voice gains are unchanged. No new nodes, activation,
sources, voice restart or completion timing changes occur on configuration.
Mixer disposal between clips retains gain; a fresh Host/reboot/accepted restore
starts at2. Unsupported backends refuse; readiness is still independent of gain.
Mounted `init.lisp` may explicitly configure it without an added JSON setting.

### H2 local encoding with the master extension

Sound controls are CAPABILITIES20, STATE21, LAST-RESULT22, BEGIN23,
ABORT-UPLOAD24, COMMIT25, START26, VOICE-STATE27, STOP28, SET-GAIN29 and
STOP-ALL30, MASTER-GAIN31 and SET-MASTER-GAIN32, under existing CONTROL syscall27. They deliberately collide with
terminal request numbers; trusted bound provider/handle identity selects
dispatch. State tags are unavailable0/blocked1/suspended2/ready3. Reasons are
ok0/unavailable1/blocked2/suspended3/full4/media-limit5/handle-limit6/
malformed7/unsupported8/stale9/transport-busy10. Operation tags are the local
control number (PCM write uses existing write_file11). Voice states are
playing1/completed2/stopped3/cancelled4; completion reasons natural-or-stop0
and cancellation1. Numeric voice controls remain low-level, not public tokens.

This adapter conservatively reserves eight bytes/sample for decoded plus
possible native planes, four/sample commit scratch, and 262148 bytes for the
65537-point fixed clamp curve. It may refuse replacement earlier than a
sharing backend, never exceed the media ledger. Its clamp pre-scales the
eight-voice sum by 1/8 and restores/clamps through the curve, with knee
interpolation tolerance below 1/4096. No browser RSS measurement is claimed.

The convenience API uses one transient immutable-clip/generation cache.
Reference ordinals freeze cold/cached choice plus complete clip/gain value;
byte-owned receipts live until datum completion/actual abort. Replay never
rewinds a cache changed by later effects. Cold plans conservatively reserve
`writes + 20` (635 at the current maximum), including private acquisitions, real drawing
barriers, LAST-RESULT and scoped ABORT cleanup; cached starts reserve 20.
A stable read-only query handle avoids conflating writable quota with readiness.
Both private handles/cache are excluded from images. Successful restore carries
counters forward so owner/clip/voice IDs are not reused.

Tracked and untracked play share one START path. The returned voice ID is read
directly from that exact START reply. A private writer-bound CAPABILITIES query
captures its owner at existing offset 72, never from the independent readiness
reader; this adds one call within the unchanged `writes + 20` reserve.
There is no global last-voice lookup, additional START, new request or ABI bump.
Reference plans retain the original canonical returned wrapper until datum
completion/actual abort, validating its session/owner/voice fields on replay.
Queries/mutations retain their original request and reply snapshots even after
audio progress, cancellation or cache replacement.

Canonical tokens contain only a private VM-session marker and exact nonzero
u32 owner/voice IDs. The marker changes only on accepted restore or fresh boot,
not refused parsing/application. Voice queries/stop/gain never acquire a missing
writer; provider owner validation prevents numeric fd reuse from redirecting
old tokens. Terminal descriptors retain completed/stopped/cancelled state until
the 64-entry history evicts them or their owner closes. A token holds no native
resources or clip, and dropping it does not stop a source.

The compiled image writer rejects canonical tokens in the actual saved user
graph (including `_`, containers and closures), not unrelated temporary stack
locals or records merely named audio-voice. Its reader independently rejects
incoming canonical-token records, even malformed ones, immediately after
reading their fields and before file application/resource reset/public roots.
Private canonical type, transport/cache and receipt roots are not saved user
cells. Pure clips and untracked sound remain image-compatible; accepted restore
resets resources/session identity and never restarts audio.

Private acquisitions count against the same 256-call datum budget, without
inserting different fd-open log entries on retry. Failed acquisition/capacity
queries retain immutable ordinal snapshots too. Generic reference BEGIN
reserves worst-case one-sample writes; a maximum raw upload without a proved
encoder plan refuses before BEGIN. The public encoder pins its first immutable
VM clip and validates complete value/gain plus every exact chunk on replay;
it does not retain a second native PCM copy in the journal. Raw tiny uploads
use frozen ordinary VM-octet roots (bounded by 256 calls × 3840 octets), separate
from the unchanged 1-MiB reply journal and native media planes. Caught divergence
poisons that datum's sound operations; safe unfinished-upload abort remains
available and never stops unrelated accepted voices.
An original no-owner STOP-ALL barrier remains its recorded no-op on replay,
even if a later operation has since acquired the private owner and played.

## 1. Boundary and current-source anchors

Build three independent layers:

```text
pure seed + synthesis parameters
             |
             v
immutable Lisp clip (signed-16 samples + explicit rate)
             |
       Lisp convenience API
             |
existing fd open / binary write / CONTROL / close
             |
per-Host /dev/snd/default provider: validation, ownership, budgets
             |
injected backend: recording OR page-owned Web Audio
             |
audio clock, bounded voices, mixer, output destination
```

Linux `/dev/snd/` is a directory containing ALSA nodes. wdos proposes the
directory `/dev/snd` and device `/dev/snd/default`, with its own small protocol.
It does **not** emulate ALSA, expose the computer's `/dev/snd`, or promise Linux
ioctl compatibility. No microphone, capture, device-selection permission,
encoded-file decoder, automatic looping or stereo playback is implied.
Mono streaming is the separately documented sound-local33..37 extension.

The source inspected for this contract includes the uncommitted F2/G2
foundations copied into the isolated worktree, not just its Git HEAD:

| Current source | Consequence for H2/H3 |
| --- | --- |
| `src/fs/vfs.js`, `src/fs/providers/console.js`, `src/fs/status.js`, `src/fs/root.js` | Provider handles route through the mount that opened them; user views share mounts, not trusted handles. Bind sound resources per Host, like terminal resources, rather than mutating a shared provider's owner. |
| `src/os/host.js`, `_writeFile`, `_control`, `_join`, `imageApply` | Host owns copied request bytes; pending work starts once and reply bytes must be delivered into the retry's buffer. Image permission preflight precedes effects; sound reset belongs only on successful restore. |
| `src/cog/system.js`, `HostFiles.#call`, `retryLine`, `#delivered` | Reference pending datums replay. The existing log has 256 calls and 1 MiB of reply bytes; mismatch truncates it, and budget exhaustion changes behavior. Neither behavior is sufficient for irreversible audio effects. |
| `src/wasm/repl-worker.js`, `src/wasm/repl-worker-kernel.js` | File writes cross the page in chunks; controls are atomic. Some terminal fast paths currently recognize request numbers without checking device identity. Fix those internal dispatch assumptions before sound integration. |
| `lib/compiler/runtime.lisp`, `%send-written`, `%write-file`, `%send-terminal` | Ordinary file output stages UTF-8; terminal output uses at most 768 characters per call. Neither is the proposed binary PCM encoder. |
| `lib/color.lisp`, `lib/console-event.lisp`, `docs/runtime.md` | Use ordinary records and private canonical type anchors; do not add a WasmGC type or change the shared recursive type group. Images retain values, not native resources. |
| `public/app.js`, `src/os/host-key.js`, `src/input/console.js`, `src/os/terminal-control.js` | Page UI owns genuine activation. Preserve the one input owner, host-key exclusions, line/raw/G2 routing and toolbar focus rules. |

Related contracts: [filesystem](fs.md), [Host/ABI](os.md),
[runtime/images](runtime.md), [console](console.md), [input](input.md).
Older version labels in those documents do not allocate sound ABI space.
The current calls are CONTROL syscall 27, frame 28, time 29, page size 30,
graphics 31. G2's terminal requests 27–30 are **within CONTROL**, not new
syscalls. Audio uses existing file calls and CONTROL 27. No new syscall numbers
are assigned. H2's numerical audio CONTROL request IDs are frozen above and
use a separate per-provider namespace.

Sound bytes never become console commands, display layers or input events.
No audio operation acquires a terminal input owner or installs Lisp callbacks
in native input/completion handlers.

## 2. Device, permissions and fd ownership

### Namespace and operations

The trusted root wiring registers `/dev/snd` in `/dev`'s listing and mounts a
sound provider there. Its directory lists `.`, `..`, `default` only. The
provider exists even with an unavailable backend, allowing honest capability
queries. An older/unwired host may return not-found; the Lisp query layer maps
that to unavailable, not to a fake ready backend.

| Operation | Implemented contract |
| --- | --- |
| Open `/dev/snd` | Read-only directory, normal scan; write open refuses. Directory byte read/write and controls other than CAPABILITIES return is-directory. |
| Open `default` | `read`, `write`, or `read|write`, including existing flags 0 meaning read. No create/truncate. Open does not create/resume an AudioContext, start sound or wait for activation. |
| Read `default` | Invalid: no PCM capture, byte stream, blocking completion read or EOF fiction. Queries use CONTROL. |
| Write `default` | Write access required. Only bytes of the current finite upload; see section 4. A non-empty write is accepted whole or refused, never partially written. |
| CONTROL | Queries require read access; mutations/start require write access. Start's reply is allowed on a writable-only fd. Wrong modes, unknown requests and incorrect buffer sizes refuse before effects. |
| Seek `default` | Invalid: no offsets, rewinding or implicit reset. |
| Scan `default` | Not-a-directory. |
| Close `default` | Stop this owner's voices, discard staging/committed data and release its budget. No implicit commit or playback. Returns 0 after cleanup is logically applied; physical output may include already-buffered samples. |
| mkdir/remove/create/truncate | No device-entry privileges. The restricted VFS rejects device mutations as read-only; direct provider calls refuse. |

Limit **eight writable handles per Host**, including the Lisp private/default
handle; eight further read-only device/directory handles. A read/write handle
counts once, as writable. Handle limits refuse with no-space before registering
a provider handle. Other filesystem handles retain their existing policy.
An unavailable sound backend still permits bounded query handles and pure
clip construction, but BEGIN/COMMIT/START refuse unavailable.

Each writable handle owns at most one staging upload and one current committed
clip. All its voices belong to that handle, not whoever happens to hold its
numeric fd later. Multiple handles share this Host's eight-voice mixer and
media budget, not a clip store or a global stop command. Closing one handle
never stops another's voices. Sharing a VFS, origin or page does not give a
different Host access to these voices. A Host teardown closes all its sound
owners. Use binding/injection at the Host user-view seam; keep the provider
free of DOM, display imports and browser globals.

The Lisp convenience API lazily opens one private read/write handle. It remains
open until teardown/restore and is not session/image data. All convenience
playback uses this owner. No public Lisp device-object API is required in H3;
ordinary numeric fds remain the low-level transport, not public voice values.

### Status and refusal details

Existing filesystem statuses remain unchanged:

| Result | Audio interpretation |
| --- | --- |
| `0` / exact positive reply length / exact write length | Successful mutation/query/upload acceptance, respectively. |
| pending (`-1`) | Transport work only; retry joins it. Never waiting for user activation, free voices or playback completion. |
| not-found (`-2`) | Unwired device or unknown path. |
| no-space (`-5`) | Handle/media/voice limit. No stealing or deferred acceptance. |
| bad-handle (`-6`) | Closed fd. |
| invalid (`-7`) | Malformed packet, unsupported format/rate, wrong access mode, unavailable backend, unknown/stale voice or invalid operation state. |
| busy (`-8`) | Blocked/suspended backend or bounded in-flight transport capacity exhausted. |
| read-only (`-9`) | Forbidden filesystem/device-entry mutation. |

Each owner retains one fixed-size last-result descriptor: operation and reason
(`ok`, `unavailable`, `blocked`, `suspended`, `full`, `media-limit`,
`handle-limit`, `malformed`, `unsupported`, `stale`, `transport-busy`).
The LAST-RESULT query reports it without clearing it. A mutation records its
reason synchronously with its result; serialize the convenience owner's
operation/result-query pair and journal both. Thus a later state change cannot
rewrite an earlier failure into a different diagnosis. Directory/open failures
have only the existing errno; no handle exists to hold detailed diagnostics.
Lisp maps runtime refusals to a normal error with message
`<procedure>: audio <reason>`, naming procedure and audio reason,
not a success boolean, unspecified value or silent skipped effect. Argument
errors use normal Lisp argument conditions before device I/O.

## 3. PCM representation, copying and resource bounds

### Clip value

A clip contains:

- Sample rate: exact integer **8,000 through 48,000 Hz**, explicit, no default.
- Channels: exact integer **1**, optional constructor argument defaulting to 1.
  The field exists for future stereo; 2 is currently unsupported, not downmixed.
- Format: **signed 16-bit little-endian PCM**, protocol format tag 1.
- Samples: nonempty vector of exact integers **−32,768 through 32,767**.
- Frame/sample count `N`: vector length for mono; **1 through 1,179,647**.
- Duration: exact `N / rate` seconds, with no independent duration ceiling.
  Byte length must equal `2*N`, at most **2,359,294**.

The count cap derives from the unchanged 16 MiB media ledger:
`floor((16777216 - 65537*4)/14)`, reserving peak PCM(2), decoded/native(8),
scratch(4) bytes per sample plus the mixer curve. It permits approximately
147.46 seconds at 8 kHz and 24.58 seconds at 48 kHz. Occupied resources can still
refuse playback; this does not supply streaming, scheduling or gapless sequencing.
The version-1 `maximum-duration-ms` capability reports the longest possible
duration at the minimum rate, not a second rate-independent validation cap.
Fractional rates/counts, booleans, floats (including `1.0`), ratios
that are not exact integers, NaN, infinities and out-of-range samples refuse.
No silent integer coercion, saturation, float quantization, normalization,
truncation, stereo conversion or native-rate substitution.

Constructor validates the entire vector before returning a clip and owns a
copy; accessors never return its private vector. The provider independently
validates packets; Lisp validation does not trust the wire or vice versa.
Backend signed-16 decoding is `sample / 32768`, giving exactly −1 through
32767/32768 in binary float32. No NaN/Inf can arise from valid PCM decoding.
Declared clip rate is preserved in backend buffer metadata. Web Audio may
resample to its context/output rate; interpolation and physical output are
backend-dependent, not bit-exact synthesis. Reject a rate/format the backend
cannot represent; never relabel its bytes with a supported rate.

### Native/media resource ledger

These are conservative **engineering choices**, not measured browser limits:

| Bound, per Host | Limit |
| --- | ---: |
| Writable owners, private owner included | 8 |
| Further read-only sound handles, directories included | 8 |
| Active voices, across all owners | 8 |
| Current committed clips | 1 per writable owner |
| Staging uploads | 1 per writable owner |
| Application-owned media buffers/reservations | **16 MiB = 16,777,216 bytes** |
| Binary write request | **3,840 bytes**, even length |
| Outstanding convenience transport request | 1 |
| Outstanding sound requests across owners | 8 |

Charge **before allocation** for staging PCM, current committed PCM, every
decoded float32/AudioBuffer plane, scratch decoding/conversion copies, and any
old decoded buffer retained by active voices after replacement. Count distinct
backing stores once: reference-sharing is allowed, unaccounted copies are not.
No per-voice sample copy: source nodes reference one immutable decoded
AudioBuffer, including overlaps of the same clip. If an adapter requires a
copy, reserve and charge it first. Pre-reserve commit scratch and decoded
capacity before decoding; allocation failure is a refusal without replacement.

At maxima, eight staging PCM buffers cost 3,840,000 bytes, eight committed PCM
buffers another 3,840,000, and eight decoded float32 planes 7,680,000:
**15,360,000 bytes**, leaving 1,417,216 bytes within 16 MiB. One maximum
float32 scratch plane costs 960,000 bytes. This does not guarantee all owners
can replace their clips while old voices retain buffers: that extra retained
data consumes the same ledger and can make replacement refuse.
Transfer staging has at most eight 3,840-byte owned payloads (30,720 bytes);
control/reply buffers are at most 128 bytes each. Charge any retained transfer
copy that becomes media data rather than double-counting a view.

VM ordinary clip vectors/parameters are language heap data, separate from this
native ledger. Runtime image size and heap constraints still apply. The 16 MiB
figure is **not a bound on browser process RSS**: engine-private render,
resampling and output buffers are opaque. Bound their inputs by eight source
nodes, finite durations and shared finite buffers. Report actual context rate
as a capability, or unknown before activation; do not claim its hidden memory
cost has been measured. No unbounded cache, completion list, worker messages or
automatic retry queue. Resource release and zero-voice cleanup do not require
requestAnimationFrame.

## 4. Finite upload and CONTROL protocol

All fields below are little-endian. No text encoding, base64, NUL terminator,
ANSI command or console batching is involved. Version 1 has exact lengths and
zero reserved fields. Unknown versions/flags/formats/requests and surplus
bytes refuse; extensions require capability negotiation and a new version or
separate request, never reinterpreting existing reserved bytes silently.

### BEGIN's 32-byte clip envelope

```text
offset  bytes  field
 0       4     ASCII "WDA1"
 4       2     protocol version = 1
 6       2     header length = 32
 8       4     declared sample rate, unsigned
12       2     channels = 1 (2 reserved, refused)
14       2     PCM format = 1 (signed16 LE)
16       4     frame count N
20       4     PCM byte count = 2*N
24       4     reserved = 0
28       4     reserved = 0
```

BEGIN validates metadata and reserves a staging buffer before installing it.
Another BEGIN while staging exists refuses; ABORT-UPLOAD explicitly discards
it. A failed BEGIN preserves both previous committed clip and prior staging.
BEGIN while blocked/suspended may stage data on an available backend, but
cannot activate it; unavailable backends refuse. Upload is not playback.

Subsequent writes are **raw PCM chunks within that envelope's declared finite
transaction**, not raw streaming to speakers. Each is nonempty, even, at most
3,840 bytes and at most the exact remaining byte count. Accepted bytes append
in acknowledged fd order; provider owns them. A write never accepts a prefix
of an overlong/invalid packet, and leaves existing staging unchanged on refusal.
The Host's existing zero-length write fast path returns 0 with no provider
call; it is a no-op and neither completes nor invalidates an upload.

COMMIT validates exact completeness, all metadata and backend support, and
reserves/decode-validates the complete clip **before** replacing the previous
committed clip. Success publishes a new non-reused clip generation, transfers
staging ownership and discards staging metadata. Failure preserves the old
committed clip and the unaudible staging upload for explicit abort/close.
An invalid later packet or commit never makes an earlier upload prefix audible.
Replacing a committed clip does not change existing voices; they retain their
old immutable decoded buffer until completion. No silent partial playback.
START is a separate operation against the exact committed generation.

### Other fixed packets

Unless BEGIN, every packet starts with this 8-byte prefix:
`u16 version=1`, `u16 total-length`, `u32 reserved=0`.
Queries initialize their output fields to zero. A successful query/control
with a reply returns its **whole exact packet length**; mutators without reply
return 0. Replies keep the prefix. Input/output aliases use Host-owned copies
and `_join` delivery, never borrowed caller memory after acceptance.

| Symbolic request | Exact bytes and fields after prefix | Result/effect |
| --- | --- | --- |
| CAPABILITIES | 128; fixed u32 fields described below, remaining bytes zero | 128-byte snapshot; no activation. |
| STATE | 16; state code, active voice count (u32 each) | 16; state independent of capacity. |
| LAST-RESULT | 16; operation tag, reason tag (u32 each) | 16; immutable snapshot for the query, no clearing. |
| BEGIN | 32-byte envelope above, no common prefix | 0, stage only. |
| ABORT-UPLOAD | 8 | 0, idempotently discard staging; keep committed clip. |
| COMMIT | 16; returned clip generation u32, reserved u32 | 16, validated replacement; zero generation input. |
| START | 32; clip generation u32, reserved u32, gain f64, returned voice id u32, reserved u32 | 32, exactly one voice accepted; output id input must be zero. |
| VOICE-STATE | 24; owner id u32, voice id u32, returned state u32, returned completion reason u32 | 24, owner validation and snapshot. |
| STOP | 16; owner id u32, voice id u32 | 0, known active voice stops; known completed/stopped voice is a no-op. |
| SET-GAIN | 24; owner id u32, voice id u32, gain f64 | 0, known active voice changes gain; completed/stale refuses. |
| STOP-ALL | 8 | 0, stops this fd's voices only; idempotent. |

CAPABILITIES u32 words after the prefix, in order: state, format tag,
channel count, minimum rate, maximum rate, maximum duration milliseconds,
maximum frames, maximum PCM bytes, maximum active voices, writable-handle cap,
read-only-handle cap, media-byte cap, charged media bytes, write-byte cap,
sound-in-flight cap, context sample rate (0 unknown), owner id (0 directory),
active voice count. Remaining bytes are zero in version 1. State/reason/operation
tags have fixed device-local enum tables to be assigned in H2 with the request
encoding; they are not syscall allocations. Directory CAPABILITIES is permitted
on its read handle, unlike other directory controls.

Owner ids, clip generations and voice ids are nonzero u32 counters, never reused
within a Host session. Counter exhaustion refuses rather than wrapping.
Host identity/generation is also checked internally by Lisp tokens and backend
receipts; an integer copied from a different Host is not authority.
Malformed fields, unsupported rate/format, missing commit, mismatched generation,
nonfinite gain, stale owner or over-capacity START refuse before source creation.
For valid START, readiness, voice slot and retained-buffer reservations are
checked together; source construction/start failure rolls back the new slot and
resources only, leaving older accepted voices unchanged.

Provider metadata/write/commit/start/query/stop operations should answer
synchronously on the page, with bounded copying/validation. The compiled
worker sleeps only for their existing transport replies. An injected backend
may need bounded asynchronous setup; it must support cancellation and an
independent finite deadline (initial target 2 seconds), with no activation/
completion wait. Pending retries join the same request and retain the same
owned input/reply; a late completion after cancellation cannot publish a voice.
This deadline is an engineering fail-safe, not a browser latency promise.

## 5. Lisp interface and value/image boundary

The clip constructor/getters, capabilities/state/readiness, untracked and
tracked play, voice predicate/state/stop/gain and stop-all are implemented in both
evaluators. These are built-in core names, no
`require` needed; future pure synthesis is a separate library.
All sample getters validate canonical clip arguments.
Predicates accept any value and return booleans.

| Procedure | Exact contract |
| --- | --- |
| `(audio-clip samples rate [channels])` | Return canonical immutable clip; vector of signed16 exact integers, explicit rate, channels default 1. Complete validation/copy; no device access. |
| `(audio-clip? value)` | Whether canonical clip. |
| `(audio-clip-samples clip)` | Fresh signed16 vector copy. |
| `(audio-clip-sample clip index)` | Exact integer sample; exact index `0 <= index < N`, otherwise argument error. |
| `(audio-clip-sample-rate clip)` | Exact declared rate. |
| `(audio-clip-channels clip)` | Exact 1 initially. |
| `(audio-clip-sample-count clip)` | Exact N. |
| `(audio-clip-duration clip)` | Exact rational seconds, `N/rate`. |
| `(audio-capabilities)` | Fresh alist with keys `state`, `format` (`s16-le`), `channels` (fresh list), `minimum-rate`, `maximum-rate`, `maximum-duration-ms`, `maximum-samples`, `maximum-pcm-bytes`, `maximum-voices`, `maximum-writable-handles`, `maximum-read-only-handles`, `maximum-media-bytes`, `charged-media-bytes`, `maximum-write-bytes`, `maximum-in-flight`, `context-sample-rate` (`#f` unknown), `active-voices`. Unwired host: `state` unavailable, limits 0, empty channels, format/context rate `#f`. No context creation/unlock. |
| `(audio-state)` | `unavailable`, `blocked`, `suspended` or `ready`; no activation. |
| `(audio-ready?)` | True exactly when that state snapshot is ready. Does not promise capacity or later audibility. |
| `(audio-play! clip [gain])` | Gain default 1; upload/cache, validate and immediately accept one finite voice, then return unspecified. Refusal raises normal error; never false or unspecified success on refusal. Does not change `_` on success. |
| `(audio-play-voice! clip [gain])` | Same but return a canonical transient tracked voice token; this non-unspecified value can replace `_`. |
| `(audio-voice? value)` | Whether canonical token, including completed/stale tokens. |
| `(audio-voice-state voice)` | `playing`, `completed`, `stopped`, `cancelled` or `stale`; retained known completion wins, otherwise stale. |
| `(audio-stop! voice)` | Stop known active voice; known finished token no-op; unknown/stale token error. Unspecified on success. |
| `(audio-stop-all!)` | Stop all convenience-owner voices, not other fd/Host owners. Unspecified, idempotent; no need to activate audio. Unwired host with no owner is a no-op. |
| `(set-audio-voice-gain! voice gain)` | Finite real gain 0–1, active known voice only; unspecified. Stale/completed token error; no implicit voice recreation. |

Gain accepts exact or inexact real numbers with finite conversion and `0 <= g
<= 1`; reject complex, NaN/Inf, booleans and values outside the interval.
There is no master-gain setting, implicit clip volume mutation, pause/resume,
scheduled-time argument, wait or callback API in H3. A gain of zero still
accepts/occupies a voice; it is deliberate silence, not dropped playback.
No unspecified result becomes an invented voice for `_`.
Pure clip construction, predicates and getters do not flush drawing or access
devices. After argument validation, all device-facing public sound procedures
use the existing `console-flush` delivery/error barrier before their operation;
retain graphics/console transport ordering without inserting sound in either
batch. A prior drawing refusal is reported before accepting sound.

### Immutable clips versus transient tokens

Clips use ordinary records with lexical type declarations, a private canonical
`%audio-clip-type` anchor and no public setters. Their private sample storage
is copied and never leaked. Printing is ordinary record printing; ordinary
equality remains identity. Do not add a new GC layout or claim sample-vector
sharing with callers. Restore must preserve canonical clip recognition and
shared record identity through existing graph serialization.

Voice tokens are separate ordinary records containing internal Host-session
identity, owner id and voice id, no sample vector or native node. They never
authorize a different owner/session after numeric fd reuse. **All reachable
tracked tokens refuse image serialization, even completed/stopped/stale
tokens.** Add explicit canonical-type checks in the image graph writer and
reader; reject forged incoming voice records before image application. This
is explicitly enforced by H3, not something generic record support guarantees.

Consequently `(audio-play-voice! clip)` at a prompt may leave a token in `_`
and make `save` refuse until it is replaced and every other token reference
is removed. Stopping is not enough. Document this prominently when shipping.
Use default `audio-play!` for fire-and-forget effects: it returns unspecified,
retains no public resource token, and does not make sound-only use poison an
otherwise savable image. It does not erase an older token already in `_`.

Private fd/cache/completion roots, AudioContext, sources, gains, mixer,
staging uploads, pending replies, operation receipts and deadlines never enter
images. A clip cache is transient, at most one current clip per owner; compare
canonical immutable clip identity on first execution, but replay must use its
recorded operation plan, not the possibly changed cache. Cache misses upload;
hits reuse only the exact acknowledged generation of this same owner/session.
No user clip contains borrowed backend handles.

Save does not stop already accepted untracked sound. Refused save/restore
does not change sound. Successful restore cancels every owner, releases media,
invalidates tokens/receipts, creates fresh resource generations and starts
silent. Saved sample data and synthesis parameter/seed values may return;
previous audio never restarts as a side effect of restoring them. A page-level
unlocked context may remain available, but no context state is restored and
readiness is queried anew. Native runtime/compiler image stamps remain the
existing compatibility check; H3 rebuilds required seeds without altering
WasmGC types or bypassing stamp validation.

The reference prompt currently does not offer compiled-session image save.
Its clip/token semantics must still match; image graph checks run in compiled
tests, with shared canonical record behavior tested in both evaluators.

## 6. Voices, mixing and completion

One Host mixer admits at most eight active sources. START on a full mixer
refuses immediately, with **no voice stealing, queueing, oldest-effect drop
or alteration of accepted effects**. Stealing would require an explicit
future opt-in policy. Starts are applied in accepted fd operation order;
independent owner requests are serialized at admission, not dispatched as
unordered parallel promises.

Decode and share finite mono buffers. Per-voice gain scales float samples;
the mixer sums active voices then applies an explicit hard clamp `[-1,1]`
before destination output. No implicit normalization, compressor, automatic
headroom, limiter gain recovery or guaranteed distortion-free overlap.
Implement an explicit bounded clipping stage (for example a fixed
WaveShaper clamp) and verify its transfer characteristic; do not rely on an
OS/device's unspecified clipping. Headless recording tests define exact
ideal sum/clamp independently; native stage interpolation/resampling can have
documented numerical tolerance, not a bit-exact guarantee.

Bound native nodes: at most eight sources, eight gain nodes and one fixed
mixer/clipping chain per Host. No persistent source per saved clip, hidden
sound-producing oscillator, connection leak or node per sample.
SET-GAIN applies at the next backend processing opportunity, with no mandatory
ramp; STOP stops at the next such opportunity. Both may click. Neither can
erase samples already rendered or buffered by the output device.
Admission replies are ordered before subsequent queries/mutations; stop/gain
apply before their successful replies, but not necessarily before speakers
finish emitting older buffered sound.

```text
validated committed data --START--> playing
playing --natural end--------------> completed
playing --STOP / owner STOP-ALL----> stopped
playing --suspension / teardown----> cancelled
known terminal state --receipt eviction / owner end--> stale
```

Natural completion comes from backend audio progress/end notification, never
from a page frame, VM elapsed milliseconds or `N/rate` wall-time guess.
Release source/gain connections and retained buffers on terminal transition,
exactly once. Stop racing natural completion is resolved by serialized backend
transition: the first terminal transition wins; later notifications cannot
overwrite it or a reused slot. Keep at most **64 completed-voice descriptors
per Host** (owner/id/state/reason only), evict oldest terminal descriptor
deterministically. Active descriptors are never evicted; no samples are kept
by completion history. An old token queries stale after eviction and cannot
control another voice. No implicit forced wait to preserve completion history.

## 7. Activation, readiness and background policy

The Tauri desktop app automatically creates/resumes its page-owned context at
startup, before user init/programs. The native Wry WebView's autoplay policy
permits this; ordinary browsers/PWAs retain explicit activation. Startup plays
no test tone, queues no effect and never restarts cancelled sources. The
two-second activation deadline and actual running-state check apply equally
to startup and manual activation. Tauri shows no sound button/status in normal
operation; refusal reveals retry controls, and successful retry removes them.
Browsers always retain the explicit activation controls.
This uses no new flags, browser-security changes, Lisp API or audio protocol.

The page retains an explicit **Enable sound** toolbar affordance. Its genuine
native click or keyboard activation invokes AudioContext creation and/or
`resume()` **inside that event handler, before awaiting anything**. The button
must not generate an audible test tone automatically. Update accessible status
from the actual context/result; pending UI activation is not a VM pending
read. Synthetic dispatched events, worker messages, arbitrary Lisp calls,
timers and remembered “user enabled last time” preferences do not prove
activation. No automatic unlock on the first console key or arbitrary toolbar
interaction. Preserve host-key/G2/line input routing; do not consume or
redispatch a program key as an unlock shortcut.

| State | Meaning |
| --- | --- |
| unavailable | No injected audible backend/API, context permanently closed/fatal or unsupported backend configuration. Recording backend is a separately identified test adapter, not proof of speakers. |
| blocked | Available but never successfully enabled; no running context. Browser activation or a refused Tauri startup needs the Enable sound action. |
| suspended | Previously enabled but not currently allowed/running, or page hidden by policy. No acceptance of new effects. |
| ready | Enabled, document eligible/visible, backend reports running. A readiness snapshot only, not capacity or audible-output proof. |

Activation rejection/timeout is reported in UI and state; no queued clips await
it and no raw input is consumed. A later genuine Enable sound action may retry.
No Lisp `audio-unlock!` is offered. Browser/Tauri WebViews use the same Web Audio
backend, with Tauri-only startup activation. Native policy refusal and
OS mute/output-device restrictions still apply. A native audio backend is future work,
not implicit Linux ALSA forwarding.

Choose explicit conservative background cancellation:

1. Ordinary `window.blur`, console `focusout`, toolbar focus and raw-input
   recovery **do not stop audio**. Input blur recovery remains its own contract.
2. `document.visibilitychange` to `hidden` cancels all outstanding voices for
   this Host immediately and makes it suspended. `pagehide` also cancels them;
   unload/teardown releases owners. These hooks do not require a render tick.
3. Backend `AudioContext.statechange` to `suspended`, `interrupted` where
   exposed, or `closed` cancels outstanding voices immediately. If new state is
   unexpectedly observed by a query/admission check before its notification,
   reconcile and cancel before admitting anything. Initial suspended context
   before Enable is blocked, not evidence of a previously interrupted effect.
4. Returning visible, `pageshow`, context resumption or clicking Enable never
   recreates cancelled sources or replays old uploads/effects. New user/program
   START is required. Readiness may become ready if an already enabled context
   is running; application code still cannot manufacture activation.

Browsers do not uniformly expose every OS interruption or notify before audio
goes quiet. Visibility policy gives a definite cancellation boundary where
observable, not a claim that every inaudible moment can be detected.
Ready/start acceptance cannot guarantee sound reaches speakers: user mute,
volume, disconnected output, WebView policy or subsequent suspension can
prevent it. Never report a queued-but-unaccepted effect as played. Distinguish
acceptance, context-running status and audible testing in diagnostics.

### Linux desktop system suspend

Linux Tauri now listens on the **system bus** to logind
`org.freedesktop.login1.Manager.PrepareForSleep`. It holds its own `sleep`
**delay** inhibitor FD during normal running; it never requests suspend,
takes a block inhibitor or changes security/autoplay settings.
`wdos://audio-sleep` goes only to the main console webview with a monotonic
safe-integer generation, independent sleeping boolean and bridge status.

The page subscribes before activation/VM boot, then snapshots native state.
Older snapshots/events cannot overwrite newer generations. Initialization and
system sleep gate playback independently of `document.hidden`. On sleep it
synchronously notifies every backend owner, issuing stop/disconnect before the
console-only `audio_sleep_ack` of that exact generation. Native releases only
its own FD on the first valid ACK or after **750ms maximum**, also capped to
**half logind's advertised InhibitDelayMaxUSec**. Missing/unresponsive pages,
duplicate signals and stale/mismatched/duplicate ACKs cannot indefinitely delay
sleep or close a later rearmed FD. Logind's own maximum also bounds OS delay.

Wake clears only system-sleep state and rearms the inhibitor; native startup
policy may resume the existing context, never reconstruct/replay sources,
voices or clips or play a test tone. Hidden pages remain suspended; new START
is required. Later Hosts see sleep too; closing one Host leaves others intact.
Main-window destruction closes the FD and stops the listener.

Bus/logind/property/inhibitor refusal or loss reports `unavailable`;
each native setup operation has a two-second deadline, and page snapshot waits
at most three seconds natively. JS bounds each listener/snapshot handshake phase
to four seconds and removes a late listener after timeout. Zero permitted delay refuses coverage. ACK expiration
reports `ack-timeout`. Toolbar/console diagnostics do not masquerade as full
cancellation capability. Bus loss during a known sleep keeps playback
conservatively suspended until valid wake or a fresh session. Other native OSs
report `unsupported`; browser/PWA activation and observable background policy
are unchanged. No gap polling or blur heuristic is used.

ACK establishes **cancellation issuance and bounded sequencing**, not physical
output silence before the OS freezes Web Audio. The previous Ubuntu failure
(old tone resumed on wake) remains a failed historical result. The subsequent
human Ubuntu/built-in-speaker retest passed silent wake, zero active voices,
fresh overlap and no bridge warning. H5 is complete for the stated tested scope.
Use this checklist when qualifying another native setup:

1. Start the same five-second tone and suspend while audible.
2. Wake: old sound must stay silent and active voices must be zero. If using a
   retained tracked token, it must be cancelled (or stale after owner close),
   never playing; headless tests cover this token boundary separately.
3. Fresh overlap playback must work without replaying the old tone.
4. Repeat hidden/minimized: wake must not override visibility; returning visible
   permits only new deliberate playback.
5. Record bridge warnings/timeouts separately. Synthetic signals, context-running
   snapshots and no noticeable Stop delay are not OS/latency proof.

## 8. Audio clock, pending replay and lifecycle

### Independent clock and exactly-once acceptance

START schedules immediately at the backend's current audio processing time;
there is no public clock/scheduling API initially. Web Audio current time is
not `Host.clock`, frame count, `get-internal-real-time` or a portable saved
timestamp. Suspension can freeze audio-clock progress while VM time advances.
No frame tick grants playback, releases completion, activates audio or expires
cleanup. Public device operations retain the delivery/error barrier specified
in section 5, but sound is not part of console or graphics batches.

Audio is an irreversible effect: reference replay cannot rewind heard samples,
undo a stopped voice, restore old gain audibly, or assume acceptance means
exactly-once physical audibility. The contract is **exactly-once acceptance
per original operation in a pending datum**, plus no automatic replay of
cancelled sound. A fresh deliberate call in a later datum is a new operation.

Required H2 internal infrastructure, before any production playback:

- Reserve a complete sound-operation plan against the reference datum's
  existing 256-call/1-MiB-reply limits **before** BEGIN, replacement or START.
  Include private acquisition when necessary, diagnostic/query calls and
  cleanup. No increasing the replay log without bound or falling through to
  its existing `#stuck` behavior after sound effects.
- Record datum identity, operation ordinal, Host/owner generation, immutable
  clip argument/byte plan, gain and logical action. On replay, byte-for-byte/
  value-equivalent input validation must occur before reusing a receipt.
  Keep the first immutable clip as a bounded datum root; do not copy all PCM
  into reply logs or trust matching memory address/length alone.
- Journal each accepted BEGIN/write/COMMIT/START/STOP/SET-GAIN, and the exact
  query/reply bytes. Replaying an accepted write must not append again;
  replaying commit must not replace again; replaying start returns its original
  voice id even if now completed/cancelled. Do not re-upload because the cache
  changed since the first attempt. Queries on replay return their original
  snapshots so branches do not depend on a later readiness/completion state.
- Give audio barriers the existing terminal-control-style output-prefix
  discipline: a first delivery may flush earlier text, while replay discards
  that already-delivered prefix rather than printing it again. Record whether
  private console/sound acquisition existed at each barrier; acquiring it later
  in a suspended datum must not insert different replay calls.
- Reuse outstanding Host `_join` work only with its recorded identity and owned
  input. Deliver reply bytes to the retry's current buffer through
  `entry.deliver`; restaging request bytes cannot overwrite them.
- Generic log mismatch/truncation must not release an accepted audio ordinal
  for reuse. If a replay diverges before a recorded audio action, fail that
  datum's audio operation safely rather than executing a second interpretation.
  Retain bounded acceptance receipts until datum completion/abort, then release
  them; no cross-datum deduplication of intentional new effects.
- STOP/gain receipts retain the original owner/voice, not current numeric fd or
  active slot. Retry never stops a newer voice or repeats an already accepted
  gain action after intervening changes. Replay does not undo heard effects.
- A reference Pending unwind must not run physical close/stop cleanup of
  suspended scopes. Actual error/abort/interrupt cancels only unfinished upload/
  unaccepted starts belonging to that operation, releases reservations, and
  preserves unrelated accepted effects. Failed datum does not update `_`.

The scope is internal binary staging, reservation/receipts and device-aware
transport dispatch. It is **not** a new public syscall, global transaction
rollback, new terminal owner or an unlimited general replay journal.
Low-level fd calls retain existing retry semantics; audio-specific journaling
must cover those calls when invoked through reference builtins as well as
convenience operations. If a reference path cannot reserve the required plan
(including generic low-level use), it refuses before effects, not later with
duplicate playback. No unsupported “raw fd escape” exactly-once promise.

### Actual transport arithmetic, not an assumed text path

Current reference arena is 4,096 bytes, with 256 for paths: **3,840 data bytes**.
The compiled page bridge has the same room. Its worker `write_file` loop
splits larger staged requests to that room; CONTROL never fragments. Runtime
ordinary `%write-file`/`%send-written` stages **UTF-8**, not PCM, and
`%send-terminal` chunks **768 characters**. Signed16 bytes encoded as ordinary
text can expand/change, and even the legacy 480,000/768 requires **625** calls before
headers: no maximum-clip replay guarantee is possible through those paths.

Require a dedicated internal binary encoder/stager in both evaluators, using
existing write_file 11, with each request at most 3,840 bytes. Raw signed16
chunks require `W = ceil((2*N)/3840)` writes: **615** at the maximum; 3,840 is
even, so no sample straddles requests. BEGIN header is a separate 32-byte
CONTROL; no per-chunk header reduces this capacity.

For an uncached convenience playback, reserve **W + 20 call slots**:
possible reader/writer acquisitions, readiness and writer-owner capability
snapshots, BEGIN, W writes, COMMIT, START, diagnostic/abort calls and real
console delivery barriers. At maximum this is **635 slots**, exceeding the
reference evaluator's unchanged 256-call journal. That cold reference operation
refuses before device effects; use the compiled evaluator for this size.
Shorter clips, including some over five seconds, can fit. Cached starts reserve **20** with the same
failure/cleanup discipline. The measured headroom covers H3's writer capability
snapshot; no budget expansion is required. Calculate before I/O and refuse
rather than silently exceed it. Unused reservations return capacity; consumed
receipts remain journaled.

Two legacy 240000-sample uncached plays in one reference datum can exceed 256 and must
refuse the second before upload/effects; place those in separate datums or
preload/reuse a clip. This is a reference replay limit, not a native voice
limit. The compiled worker does not rerun its datum, but must retain bounded
transport/admission and the same audio semantics. H2 tests must count actual
binary requests and barriers through both real bridges. Do not claim the
existing ordinary ports already provide the encoder/reservation.

### Lifecycle outcomes

| Event | Contract |
| --- | --- |
| Natural completion | Terminal descriptor, release source/gain/media refs; no frame required. |
| Close owner | Stop owner voices, drop staging/current clip and receipts; other owners unchanged. |
| Interrupt/abort/native trap | Discard unfinished operation uploads and unaccepted starts; already accepted unrelated voices continue. Host teardown, if it follows, cancels all. No replay on continue. |
| Halt/exit/reboot/worker termination | Cancel all this Host's voices, requests and owners, disconnect mixer/resources. Late callbacks check generation and cannot resurrect sound. |
| Ordinary blur/focus change | Continue audio; preserve separate input recovery. |
| Hidden/pagehide/observed backend suspension | Cancel all voices; no automatic replay on return. |
| Save | Retain pure data; refuse reachable tracked tokens. Do not stop untracked voices as a side effect. |
| Refused restore, including image stamp/graph/path/apply failure | Sound, owners, voices and pending acceptance remain unchanged. No early sound reset during preflight or file application. |
| Successful restore | Only after the full restore is accepted, cancel/reset all owners/resources, invalidate generations; restored session starts silent. |

Existing image application can encounter filesystem failure after permission
preflight; audio reset must be on the successful final application/session
commit path, not the start of `imageApply`. Do not claim filesystem writes
are globally rolled back. Review the compiled restore handshake so a later
refusal cannot occur after sound teardown. If no successful-commit hook exists,
add that narrow internal lifecycle hook in H2/H3; do not reset on speculative
image parsing. Teardown and independent timers/backend notifications work
without frame ticks; page freezing may delay JS cleanup itself, so cancelling
finite native sources on hidden/pagehide before freeze matters.

## 9. Pure bfxr-style synthesis boundary and implementation

H4 is implemented as **`lib/audio-synth.lisp`, explicitly required**, not a
host synthesizer or audio device command.
Seed + validated parameters + rate + duration produces equivalent samples in
both evaluators even when sound is unavailable. No implicit time/random source,
AudioContext, native oscillator, device open, input callback or hidden playback.
Parameter records/sample data may be saved; synthesis work is ordinary Lisp.

Implemented slices: waveform (square/saw/sine/triangle), amplitude envelope,
frequency and slide, vibrato, seeded noise, then one-pole filters. Presets:
pickup, jump, laser, hit, explosion; randomization/mutation uses an explicit
seed and bounded parameter domain. No promise of bfxr/sfxr preset-file import,
export, numerical algorithm identity or bit-exact compatibility. Parameter
units, PRNG arithmetic and numerical tolerances were frozen before H4 code.
The frozen version-1 contract is [audio-synthesis.md](audio-synthesis.md);
the full user API, bounds/order and runnable recipes are in
[manual chapter14](manual/14-finite-audio.md#deterministic-synthesis-without-a-device).
No core boot, host transport, syscall or ABI26 changes were needed.

Floating synthesis output crosses an **explicit pure/offline signed16
conversion helper** (`audio-float->signed16` / `audio-floats->clip`), not
`audio-clip`'s constructor. Implemented conversion
policy: reject nonfinite samples first; explicitly clamp to `[-1,1]`, multiply
by 32768, round to nearest integer with ties away from zero, then saturate to
`[-32768,32767]`. Normalization, if offered, is a separate explicit operation.
Make this lossy conversion visible in the helper name/documentation; never
change the integer clip constructor to accept/clamp floats silently.
`audio-normalize-samples` is separate and explicit. Exact PRNG/quantization
cases match; actual-VM sample comparisons allow absolute1e-9 floats and
1 signed16 unit near rounding boundaries, separately from backend/listening.
Import/export remains deliberately out of scope, with no compatibility promise.

The following playback sketches require previously generated signed16 vectors.
For complete runnable finite programs, use the linked examples above or
`audio-seeded.lisp` (headless pure generation) and `audio-seeded-play.lisp`
(readiness-checked low-gain laser). Both are quiet on load/require.

```lisp
;; Finite tone skeleton: already-generated signed16 data, explicit rate.
(define tone (audio-clip tone-signed16-vector 22050))
(audio-play! tone 0.25)             ; unspecified, preserves _

;; Overlap skeleton: separate datums avoid large reference upload reservations.
(define pickup (audio-clip pickup-signed16-vector 22050))
(define hit (audio-clip hit-signed16-vector 22050))
(audio-play! pickup 0.4)
(audio-play! hit 0.4)               ; overlaps if the first is still playing

;; Tracked stop skeleton: retaining v (or a token in _) makes save refuse.
(define v (audio-play-voice! tone 0.2))
(audio-stop! v)
(set! v #f)                        ; also remove any other retained token
```

The user manual, authority/glossary, extension metadata and offline inventory
cover synthesis procedures and seeded examples too; no packet dumps belong
in the user manual.

## 10. Acceptance matrix and implementation order

The following is the accepted validation matrix. H2/H3 focused pacing checks
exercise both actual VMs with a recording backend, including public tracked
APIs, pending receipts, canonical image graph refusal and silent restore.
H4 synthesis has actual reference/compiled headless validation. Physical/native
gates remain incomplete and independent.

| Area | Both evaluators / headless recording | Real browser / Tauri WebView |
| --- | --- | --- |
| PCM | Limits/endpoints, exact rate/duration, integer-only samples, getter copies, mono/stereo refusal, LE bytes; no device needed to construct. | Declared buffer rate retained; audible duration/pitch at output rate different from clip rate. |
| Device/upload | Restricted permissions, listing, query modes, no entry mutation; chunk completeness, truncated/extra bytes, version/reserved/format errors; failed commit preserves old clip; no audible prefix in recording log. | Valid finite upload/start through actual worker and reference paths; no unsupported-rate relabeling. |
| Bounds | 8 writable + 8 read-only handles, global 8 voices, 16 MiB ledger, scratch/retained replacement accounting, refuse before allocation, ninth voice preserves earlier voices, release on completion/close. | Native node/buffer release instrumentation and repeated overlap/replacement; measure rather than assume cost/latency. |
| Dispatch | Audio request numerically equal to terminal defer/flush/key/read-event requests must still reach audio; forged/nonterminal fd cannot take terminal fast paths. Preserve G2 requests and console/graphics batch ordering. | Exercise actual worker/page bridge, host key and toolbar focus while sound runs; no extra input owner. |
| Replay | Pending read after play/stop/gain, restaged reply buffer, completion/suspension before retry, cache changed, mismatch/divergence and budget-boundary refusal; original voice acceptance exactly once. Legacy 240000-sample clip uses 125 writes plus actual controls/barriers; current maximum uses 615 and safely refuses cold reference playback. | Both actual evaluators with real async fd waits; no duplicate audible effect on reference retry. Listening is corroboration, receipt counts are acceptance proof. |
| Lifecycle/image | No frames: completion/close/halt/reboot cleanup, late callbacks stale; canonical clip image identity; all tracked tokens poison graph including `_`; absent token permits save during untracked playback. Refused parse/stamp/graph/permissions/apply leaves sound unchanged; successful restore silent. | Real page hide/show, OS interruption where available, shutdown/reboot/restore and background policy. No restart on return. |
| Activation | Fake adapter reports unavailable/blocked/suspended/full honestly; synthetic DOM event is **not** accepted as evidence of genuine activation. No program input consumed/no unlock wait. | Fresh browser profile/autoplay-restricted session: first Lisp play refuses; actual native mouse click or keyboard activation on Enable sound attempts creation/resume; event-dispatch script does not prove unlock. Check running status and listen after a new explicit play. |
| Mixer | Ideal signed16 decode, per-voice gain, sum/clamp, zero gain occupancy; no compressor/headroom/stealing; ordered stop/gain and bounded 64 terminal receipts. | Audible overlap, clipping behavior, stop clicks/latency, context/output mute; report backend tolerance and observed latency separately. |
| Synthesis H4 | Seed reproducibility, envelopes/pitch/noise/filter bounds, nonfinite refusal and explicit quantization; cross-evaluator tolerance independent of speakers. | Listening validates usefulness, not deterministic sample identity or bfxr compatibility. |

Run audible checks in at least Chromium and WebKit/Tauri on the supported
desktop OS; add Firefox/browser coverage where available. Record OS, browser/
WebView version, actual activation action, context state/rate, visible/hidden
transition, output route and observed result. Synthetic input/headless
recorders cannot prove autoplay permission, latency or physical audibility.
No native audible testing was performed for H1.

### H2 priorities

1. Freeze device-local encoding; pure PCM/parser/ledger and recording backend.
   Implement handle-aware special dispatch and bounded binary staging first.
2. Add reference operation reservation/receipt infrastructure and tests at
   exact call/byte boundaries; no production playback before replay safety.
3. Provider/Host owner binding, atomic BEGIN/COMMIT/START, completion accounting,
   stop/gain, image-success lifecycle hook, no-frame cleanup.
4. Page-owned Web Audio adapter, eight-voice mixer/clamp, genuine Enable sound
   UI, explicit background cancellation and honest capabilities.
5. Actual worker/reference transport and browser/Tauri acceptance. Existing
   syscall numbers stay fixed; TODO H2's “unused ABI allocations” does not
   authorize a new audio syscall under this contract.

### H3 completion

Canonical immutable clips, pure getters, unspecified play, tracked tokens,
state/capabilities and stop/gain now run in both evaluators. Compiled image
writer/reader voice refusal and canonical clip identity have actual-VM checks.
Private fds/cache/receipts remain outside images; output/console/input/frame
semantics and ABI26 are unchanged. Completion is query-only, with no additional
wait API. Two finite guarded examples, manual chapter14, authority/glossary,
extension metadata and offline inventory document the delivered behavior.

### H4 implementation and remaining risks

The separate pure library validates all parameters before bounded O(count)
sample work. `--module audio-synth --timing` profiles actual VMs; the maximum
240000-sample clip is a headless sanity check, not a real-time guarantee.
No native oscillator, wall time, device open, callback or implicit random
source participates. Vectors/parameters/clips are image data, not resources.
Other risks: transfer/barrier counts, reference replay divergence, decoded
replacement accounting, Web Audio clipping implementation, late backend
callbacks during teardown, restore success timing, and WebView activation/
suspension differences. Latency/audibility tests must not be replaced by
deterministic sample tests, or vice versa.

### Historical H1 checkbox mapping

The original H1 design acceptance mapped its six design checkboxes to these
sections of `docs/audio.md`:

| H1 task in TODO | Settled sections |
| --- | --- |
| Device open/read/write/control/capabilities/permissions | 1, 2, 4, 5; required dispatch safeguards in 8 and 10 |
| PCM/endian/rate/channel/limits/validation | 3, 4; explicit synthesis conversion boundary in 9 |
| Clip/voice/resources/copy/close/stale/images | 2, 3, 5, 6, 8 |
| Overlap/voices/gain/clipping/bounded backpressure | 3, 4, 6, 8 |
| Readiness/missing/suspended/genuine activation/refusal | 2, 5, 7, 10 |
| Audio clock/replay/halt/reboot/blur/background/restore | 6, 7, 8, 10 |

This historical mapping does not describe current implementation status.
H2/H3/H4 are implemented. H5 passed for the tested Ubuntu/Tauri and Linux
Chromium 152 setup after the sleep/wake bridge fix. The original failure remains
historical evidence. Other platforms, engines and numerical latency are not
certified. See the [scoped retest](manual/14-finite-audio.md).
