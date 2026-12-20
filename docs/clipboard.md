# G6 — explicit shared OS clipboard text

The authoritative public contract is [manual12](manual/12-console-input-and-layers.md#os-clipboard-text).
`clipboard` is optional, quiet on require/load. Four procedures are implemented
in the actual reference and compiled runtimes. Capability never reads/prompts;
content snapshots and writes are explicit application access, not input events.

## Transport and ownership

`/dev/clipboard/text` is a trusted `ClipboardProvider`, bound fresh per restricted
VFS/Host. Provider **class/handle identity**, not path or request numbers, attests
clipboard authority. No new syscall, graphics operation, terminal operation or
WasmGC layout is added; ABI26 file open8/close9/control27 carries copied packets.
The runtime's private `%clipboard-exchange` owns one descriptor per finite public
call, closes on completion/unwind and exports only strings/booleans/statuses.
There are no public ports/tokens; ordinary file read/write/seek refuse. Closing a
staged upload cancels, never commits. Live ordinary binary ports already refuse
session images; callers cannot serialize a usable clipboard descriptor.

Packets are at most3072 bytes: u32 version1/status at0, u32 length at4,
optional bytes at8. Provider controls:0 capability,1 snapshot,2 begin upload,
3 append chunk,4 explicit commit,5 snapshot pull,6 cancel. Begin's length reserves
at most65536 bytes. Chunk count must match the whole source and fit the reservation.
Commit requires every byte and strict UTF-8/full scalar/NUL validation **before**
backend write. Snapshot validates the entire backend value before publishing its
length; pulls copy at most3064 bytes into joined reply memory. Fragmentation may
split an encoded scalar internally; decoding occurs only after full collection.
No OS effects occur at begin/chunk/pull/cancel/capability/open/close.

Statuses:0 ok,1 unavailable,2 permission-required,3 refused,4 busy,5 limit,
6 invalid,7 cancelled. Error-object irritants carry the symbolic status.
Unsupported capability is a normal false, never fatal startup.
Native no-text and empty map to empty read/#f has; native refusal is not no-text.

`Host._join` starts async control once, owns request/reply bytes and delivers into
the currently restaged memory when the caller takes its answer. Reference
`HostFiles` reserves32 calls/66000 reply bytes before a public operation and locks
its remaining datum journal against divergence/capacity exhaustion. Each actual
operation uses at most26 device calls plus normal barriers, within the existing
256-call/1MiB budget. Earlier accepted reads/writes replay from that journal.
Snapshots and staging are transient native-side state, never VM cache values.
The private preflight primitive validates complete values directly in the
reference host and with the same scalar/UTF8 rules in compiled Lisp, so exact
64KiB writes fit the reference's unchanged five-second evaluator budget.

Eight handles/Host, one pending operation/Host, four unfinished jobs/realm.
Cancellation discards staging/snapshots and rejects unissued external actions.
Per-request AbortSignals cancel only their owning browser action; closing a busy
second Host cannot cancel another Host sharing the same backend. Native APIs
without abort support ignore the signal and remain quota-counted.
Late backend promises remain charged until completion; generation checks prevent
their replies reaching a new handle/Host. Compiled interruption wakes a pending
clipboard control into the ordinary debugger; continue rejoins it. Abort/native
trap/top-level completion reset clipboard authority. Reference interruption
cancels and unwinds. Halt/reboot/accepted restore reset; refused restore's
permission preflight preserves unrelated resources. Issued writes may finish
after cancellation: no rollback or covert previous-content read.

## Backends and permission boundary

Native `clipboard_read_text`/`clipboard_write_text` are custom registered Tauri
commands, explicitly granted only to main (not manual or remote webviews).
Commands also check main label, root/index path and trusted local asset origin
(or the configured development origin). Backend support is automatic; no Enable,
opt-in, activation test or per-call app dialog. `arboard`3.6.1 is pinned, text-only
with Wayland data-control support and X11 fallback. A lazy retained service avoids
opening an absent OS service during startup and retains X11 selection ownership.
An atomic admission guard bounds work **before** spawn_blocking; mutex refusal
and OS failures are explicit. Native unit tests inject a service and never open
the real clipboard. Missing/unsupported OS services remain an operation error.

Browser `browserClipboard` publishes one external operation action. Only its
trusted click calls readText/writeText directly, before Promise/await/worker
delivery; permission/secure context/transient activation remain engine-owned.
No clipboard data cache, global listener, paste shortcut hook or input reader is
added. This deliberately does not attempt worker-manufactured activation.
Node CLI/editor and initial standalone applications keep the unavailable backend.

## Native REPL clipboard events

Top-level/continuation reads privately opt into `PromptClipboard` on the one
console input owner. A transient focused textarea receives supplied native
Paste/Copy events; it never calls navigator/native clipboard APIs or polls.
Only its current, focused, unmasked REPL read accepts them. External controls,
application reads/raw/TEXT input and debugger reads cannot inherit this authority;
closed proxy events cannot target a new read. Application TEXT capture is separate.

Paste validates complete Unicode/plain text, normalizes CRLF/CR to LF, and stages
at the caret. Enter alone submits the block; Shift+Enter adds LF, Escape cancels.
4096 UTF8 bytes (the existing prompt reply capacity) and65536 visual cells bound
the merged source. Refusal shows a status and preserves the draft. The line
editor's clipped viewport retains offscreen source and scalar caret offsets.
Copy exports the entire editable block; empty input never clears the clipboard.
No selection, output-copy or IME editor is added.

Private trusted `Host.readPromptLine` now replies in UTF8. Both actual REPLs
decode it before parsing, and compiled debugger reads decode UTF8 without opting
into paste. Ordinary syscall6/terminal application reads retain their historical
byte contract; syscall numbers/ABI26/capacities are unchanged. No line replay,
synthetic keys or queue of future input is introduced, so a program's input cannot
consume a pasted tail. History retains one submitted block; ordinary results,
`_`, printing, prompt styling and reader error/continuation behavior remain normal.

`tools/paces-repl-clipboard.mjs` covers supplied fake DOM events, exact bounds,
Unicode and both actual VMs. This is not physical clipboard/keyboard acceptance.

## Validation boundary

`tools/paces-clipboard.mjs` uses injected backends, actual provider/codec/Host and
both actual VMs/worker. Browser developer fixture is fake-only. No automatic
test may read, overwrite or secretly restore the real clipboard.

The user passed the consented short Tauri read/write/native multiline paste/Copy
card on2026-12-19. That closes practical G6 acceptance for the tested profile;
other browser permission/gesture and platform/format cases remain deferred.
Future tests still require separate consent; see the
[human card](../tools/browser/g6-clipboard-acceptance.md).
