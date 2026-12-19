# System toasts

`(require 'toast)` quietly adds `(toast! text [level [milliseconds]])`.
Text is1..256 Unicode scalars; level is `info`, `warning` or `error` (default
`info`); duration is an exact250..10000ms (default2000). Text accepts newline/tab,
not NUL, invalid Unicode or other controls. The result is unspecified; refusal
raises a normal condition without replacing `_`. Headless/no-service hosts refuse.

This is a **wdos canvas system plane**, not HTML, an OS notification, a modal or
an application layer. It composites after all eight slots, including during
REPL/debugger input and restoring console screen leases. No application slot,
caret, cell contents, selected style, focus or input subscription changes.
There are no clicks, dismissal keys, sounds or user-defined callbacks.

## Lisp service and host boundary

`lib/system/toast-service.lisp` owns queue/coalescing/promotion/expiry, wrapping,
clipping and final styled cell rows. It runs in a dedicated bare reference
evaluator, **not the user's evaluator**. The page's compositor drives this
trusted context, even when the compiled worker waits or runs an application.
Only trusted shipped code is evaluated; incoming text is copied literal data.
It has no user macros, Host syscalls, file/network hooks, console output or input.
This is a separate interpreter context, not another OS thread: a blocked page
thread still delays rendering, as it does for every other wdos display.

Eight messages total, at most three visible. An identical message/level from
the same Host coalesces and restarts its visible timeout. Pending timeouts start
when promoted into the first three; overflow refuses. Each Host gets a private
owner token, so clear/teardown cannot discard another Host's messages.
The plane uses actual atlas text-cell geometry and a maximum48-cell panel width.
Up to three body rows are hard-wrapped/clipped, with an ellipsis for overflow.
Too-small surfaces hide painting; monotonic timers still expire visible messages.
Unicode is retained as data; unsupported font glyphs project to `?`.

`/dev/toast` is a trusted per-Host `ToastProvider`: one bounded2048-byte JSON
record followed by LF per output descriptor. Version1 records are
`[1,text,"info"|"warning"|"error",duration]`. Partial writes only stage copied data;
the final LF validates the entire record and commits synchronously once. A
same-write suffix refuses before effects. Close cancels incomplete staging and
never commits. Eight handles bound staging; no new syscall/ABI or journal budget.
Ordinary write/close replay is handled by the existing HostFiles journal.
Explicit library calls preflight all data and encode before opening the device.
Device writes do not enter session file logs; accepted restore/Host teardown
clears only its owner's queue and descriptors. Refused restore preserves them.
Queue, owner tokens and service interpreter state are not session-image data.

## Native/system callers

The REPL's native Paste/Copy events call the same Host-bound service directly.
Its previous HTML status banner is removed. Successful messages normally expire
after2s; errors after4s. Native feedback is best effort if the system queue is full;
notification refusal never corrupts or cancels accepted input. Other apps post
through the Lisp API without owning a screen or running another input loop.

The display loop schedules the next deadline rather than continuously repainting.
Removing/expiring toasts recomposites the underlying planes; it never erases or
repaints console cells. Halt/reboot/accepted restore clear transient notifications.

## Evidence

`tools/paces-toast.mjs` exercises the actual isolated Lisp service, provider,
native compositor, and both actual user evaluators; no OS notification or clipboard
API is called. The guarded `/usr/examples/system-toasts.lisp` is quiet on load and
explicit on run-file. Synthetic/canvas recorder evidence is not physical-platform
certification.
