# PCM streaming — optional human listening card

## Practical example acceptance

The user reported “The examples work” after receiving the two commands below.
That closes practical example acceptance for the mono PCM streaming task.
Exact host/version, numerical counters and optional interruption/minimize
results were not separately reported; this is not full-card or universal native
certification. The remaining card is reusable optional qualification, not a
requirement to repeat the accepted examples.

Automated checks use injected clocks/backends only. Existing finite playback
and native sleep acceptance remain valid; do not repeat their full cards.

Use an updated compiled Tauri session, or a browser after a genuine **Enable
sound** click. Start with a comfortable speaker/OS volume and master gain1.
The person launches their own app; an agent must not launch a personal Tauri
profile or change OS volume/configuration automatically.

1. Run `(run-file "/usr/examples/audio-stream.lisp")`. Expect a quiet, roughly
   three-second220Hz tone and a completed summary with48000 played samples.
   Record the reported underruns and any audible gaps/clicks. Repeat once.
2. Run `(run-file "/usr/examples/audio-stream-underrun.lisp")`. Expect two short
   quiet blocks separated by deliberate silence, completion,1600 played samples
   and one reported underrun. This example's constant blocks may click; it tests
   starvation accounting/resumption, not a musical waveform.
3. Load the first example quietly, then `(demo-audio-stream 10)`. Use Host+C,
   then Abort. Expect no resumed stream and a usable prompt. Report any cleanup
   refusal; physical silence cannot be inferred from a logical zero-voice count.
4. Optionally hide/minimize during a fresh run, then return. Expect cancellation,
   not replay/restart of the old queue; explicitly rerun for fresh playback.

Record app/browser version and observed results. No microphone, OS clipboard,
file writes, automatic activation, encoded decoding or universal hard-real-time/
hardware gaplessness claim follows from this card.
