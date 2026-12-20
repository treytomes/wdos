# H6 mono PCM streaming

Core `audio-open-stream`, `audio-stream-write!`, `audio-stream-start!`,
`audio-stream-status`, `audio-stream-finish!` and `audio-stream-stop!` extend the
existing per-Host sound device. No new syscall, activation path, native bridge,
microphone permission, decoder or VM callback. Both evaluators expose the API;
ongoing producers belong in the compiled worker, not reference datum replay.

`audio-capabilities` advertises `streaming?`, `maximum-stream-samples`,
`maximum-stream-write-samples` and `maximum-stream-chunks`; capability does not
mean activation, free capacity or audibility. Its128-byte packet adds these
u32 fields at80/84/88/92 without changing earlier fields.

## Contract

Signed16 exact mono samples, rate8000..48000Hz, explicit capacity1920..48000
samples, gain0..1. Open requires ready audio and reserves one of the existing
eight voices plus `capacity*14` media bytes. Finite clips and streams share the
16MiB Host budget and existing mixer reservation. This is conservative backing
accounting, not process RSS or a bound on all engine/native node overhead.

Open is silent **priming**. Writes copy/validate complete1..1912-sample chunks;
at most64 chunks and the requested capacity remain outstanding. A refused
capacity write consumes nothing, returns#f, and does not manufacture a pending
operation. Callers retain the chunk and retry after yielding. Other refusals
raise errors. Start requires a nonempty queue, schedules it20ms ahead of the
audio clock, and is idempotent while active. Finish starts a primed queue if
needed, marks end-of-input and drains; empty finish completes immediately.

Scheduling uses `AudioContext.currentTime`, not page frames, wall-clock timers
or one message per sample. Each accepted chunk is a bounded AudioBufferSource
scheduled exactly at the preceding chunk's declared end. PCMStream is the shared
clock/queue implementation for native and injected recording adapters; native
onended callbacks only reclaim nodes/complete the final drain, never run Lisp.
BufferSource scheduling supports native rate conversion; sample count/rate
remain the producer's units. No AudioWorklet/SAB or engine flag is needed.

Capacity is conservative: an entire chunk stays charged until its scheduled end,
even if partly played. Queries and native completion callbacks prune using the
audio clock, so a delayed callback cannot prevent subsequent capacity recovery.
Snapshots expose priming/playing/draining/completed/stopped/cancelled,
queued/free samples, underrun episodes, completed samples and queued chunks.
Played means whole completed input chunks, not a hardware presentation timestamp.
Counters saturate at4294967295. At most64 terminal voice/stream descriptors remain;
eviction makes an old token stale.

Once started, an empty queue beyond its tail is silence. Count one underrun
episode until new input is accepted. Resume20ms ahead of the current audio clock:
never replay consumed samples, catch up with a burst or pretend a frame is a
sample clock. No underruns accrue during priming or intentional final drain.
The scheduler offers no hard real-time guarantee: slow Lisp, source creation,
main-thread stalls or native output buffering can still produce gaps/clicks.
Prepare enough PCM ahead of time; use sensible chunks (e.g.1024), not tiny writes.

Stop discards only the target stream; private `audio-stop-all!` stops its streams
and finite voices together. Close/halt/reboot/accepted restore, visibility,
context interruption and native sleep cancellation share existing audio policy.
Cancelled streams never restart on recovery. Stop after finishing is harmless.
Master volume applies to the shared compensated mixer before its existing clamp.
No hardware flush/instant physical silence, pause/resume or latency claim.

Canonical stream records are core boot types with session/owner/id only; all
reachable tokens, even stale/stopped, refuse image save and incoming restoration
before effects. Keep tokens local, use dynamic-wind cleanup and return ordinary
summaries. Reference control ordinals copy requests/replies and retain accepted
token identity; pending replay never schedules the same chunk twice. No replay,
fuel or time budget was widened.

## Sound-local wire extension

Existing syscall27/control and trusted sound-handle identity select dispatch.
Packets retain version1/u16-size/u32-zero at0/2/4.

| Control | Packet |
| --- | --- |
|33 Open|32 bytes: u32 rate8, capacity12, f64 gain16; reply owner24/id28|
|34 Snapshot|40 bytes: owner8/id12; zero tail; reply u32 state16, queued20, free24, underruns28, played32, chunks36|
|35 Write|16-byte owner/id header + even signed16-LE PCM; total18..3840; accepted returns full packet, capacity returns STATUS.busy|
|36 Finish|16-byte owner/id; returns0|
|37 Start|16-byte owner/id; returns0|

Stop uses existing28. State codes0..4 retain voice meanings,5 draining,6 priming.
Open/start/write/finish require write authority; snapshot requires read. Generic
file writes remain finite upload only, never implicit stream input. Maximum
1912 samples follows the unchanged3840-byte atomic worker transport.

## Evidence and examples

`npm run paces -- --module audio-stream` exercises bounded queues, injected
audio-clock sequencing/starvation/drain, native-like scheduling, authority,
capacity/media/voice cleanup, actual evaluators and compiled lifecycle/examples.
No test activates a real audio context or accesses the OS sound device.

`audio-stream.lisp` incrementally generates a finite sine tone with bounded
prefill/retry/drain; `audio-stream-underrun.lisp` deliberately waits for an actual
underrun before resuming. Loads are quiet. The user reported that both examples
work, closing practical example acceptance for mono streaming. Exact host/version,
counters and broader interruption/minimize observations were not separately
reported; this does not certify every Tauri/browser target or universal gaplessness.
The optional short card is `tools/browser/pcm-stream-acceptance.md`; no agent
physical sound test or personal Tauri launch is included in these checks.
Stereo, automatic looping, music/TTS synthesis algorithms and encoded formats
remain separate H6 work.
