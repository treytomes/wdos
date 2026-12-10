//! The wdos kernel, compiled to `wasm32-unknown-unknown`.
//!
//! It boots into a shell: a banner, a prompt at the caret of the last row, and a
//! command table (`cd`, `dir`, `sanity`). It owns the plane band in `memory.rs`,
//! so the shell paints its own screen and the typed line is allocated from the
//! heap above the band.
//!
//! The five-step run `src/core/sanity.js` still boots into is the `sanity`
//! command here, and the parity paces drive it through both kernels: the demo is
//! a program, not a boot path.
//!
//! `lisp` hands the console to the Lisp prompt: the shell blanks it, prints the
//! prompt's banner and reads a line at a time, and every line goes through
//! `eval::wdos_repl`, which is the ported evaluator over a session that keeps its
//! definitions from line to line. `exit` comes back to the shell. A grid change re-lays the plane and carries on —
//! the path, the typed line and a running demo all survive it — which is why
//! `tick` never calls `start` again.
//!
//! A kernel cannot sleep, so slow is a property of the driver: each tick reads
//! `timeMs` and does nothing until the step's deadline has passed. After the
//! prompt, each tick polls `read_line` — non-blocking, so the machine waits for
//! a line by returning rather than by sleeping — and echoes what it gets.
//! `docs/core.md` is the design, `docs/os.md` the ABI, and `src/os/wasm.js` the
//! loader that checks the exports below before anything boots.
//!
//! `npm run wasm` builds this crate and writes `assets/wasm/wdos-kernel.wasm`.

#![no_std]

pub mod eval;
pub mod library;
mod memory;
pub mod reader;

pub use reader::{wdos_in, wdos_out, wdos_parse};

use memory::{Heap, ATTRS, CHARS, HEAP_BASE, HEAP_LIMIT, MAP_BASE, PAGE, PLANE_CELLS};

/// The ABI this kernel is built against, mirrored from `src/os/abi.js`.
///
/// Version 5 added the filesystem calls, version 6 the one that removes a
/// directory entry, and version 7 the one that makes one — which a restore needs,
/// because a tree that never had `/etc` must have it made before a script can go
/// back there. Version 8 added the two calls a compiled program needs: `compile`
/// turns Lisp text into a `wasm32` module, and `run_module` runs one through the
/// host. Version 9 adds the two calls an image with files needs: `image_files`
/// asks the host for the section of written files an image carries, and
/// `image_apply` puts that section back into the tree. Version 11 adds
/// `write_value`, which a compiled program uses to print a value: the host has
/// the printer, so the text is the evaluator's, and version 13 gives it a mode
/// so `write` can ask for the written form, version 14 adds `pow` for a compiled
/// program's `expt`, and version 15 adds `format_value`, which writes a value's
/// text into a compiled program's memory so its failure message reads as the
/// evaluator's does. This kernel imports `syscall` with four arguments so it can
/// make every one of them.
const ABI_VERSION: i32 = 15;

/// Syscall numbers, mirrored from `src/os/abi.js`.
const SYSCALL_TIME_MS: i32 = 2;
const SYSCALL_CLEAR: i32 = 3;
const SYSCALL_CONSOLE_SIZE: i32 = 4;
const SYSCALL_PRESENT: i32 = 5;
const SYSCALL_READ_LINE: i32 = 6;
const SYSCALL_WRITE_CELLS: i32 = 7;
const SYSCALL_OPEN: i32 = 8;
const SYSCALL_READ: i32 = 10;
const SYSCALL_CLOSE: i32 = 9;
const SYSCALL_SCAN: i32 = 13;
const SYSCALL_MKDIR: i32 = 15;
const SYSCALL_COMPILE: i32 = 16;
const SYSCALL_RUN_MODULE: i32 = 17;
const SYSCALL_IMAGE_FILES: i32 = 18;
const SYSCALL_IMAGE_APPLY: i32 = 19;

/// `open`'s read flag, from `src/fs/status.js`.
const OPEN_READ: i32 = 1;

/// What `read_line` answers besides a line and its length.
const READ_LINE_UNAVAILABLE: i32 = -1;

/// The origin that means "wherever the console's caret already is" (`CARET_ORIGIN`).
const CARET_ORIGIN: i32 = -1;

/// Bytes reserved for the typed line, after the planes.
const LINE_CAPACITY: u32 = 256;

/// Bytes one prompt source may take: a form a person splits over lines, still
/// well under the input buffer the reader works from.
const SOURCE_CAPACITY: u32 = 1024;

/// What the prompt prints while the form it has is not finished.
const LISP_MORE: &[u8] = b".. ";

/// What the prompt says when a form will not fit in one source.
const FORM_TOO_LONG: &[u8] = b"error: form too long\n";

/// Bytes reserved for one line of shell output, after the typed line.
const OUTPUT_CAPACITY: u32 = 128;

/// Characters the current path may take, so the prompt always fits a row.
const PATH_CAPACITY: u32 = 48;

/// Milliseconds between steps, and between cursor blinks.
const STEP_MS: i32 = 200;
const BLINK_MS: i32 = 500;

/// The frame's top row: one below the status lines, one above the prompt.
const FRAME_TOP: u32 = 4;

/// How many steps the demo has before it leaves its prompt on screen.
const STEP_COUNT: u32 = 5;

/// What the machine is doing between ticks: waiting at the prompt, painting the
/// five-step demo the `sanity` command started, or reading Lisp.
const MODE_PROMPT: u32 = 0;
const MODE_SANITY: u32 = 1;
const MODE_LISP: u32 = 2;

/// What a shell command that stopped on a wait carries on with. `dir` and `cat`
/// are loops, so replaying them would spend the line log a call at a time and
/// stop part-way through a long listing or a big file; they keep the handle they
/// opened and the place they reached instead, and the next attempt runs on from
/// there. `cd` is three calls and replays, so it needs no phase.
const RESUME_NONE: u32 = 0;
const RESUME_DIR: u32 = 1;
const RESUME_CAT: u32 = 2;
const RESUME_CLOSE: u32 = 3;
const RESUME_IMAGE: u32 = 4;

/// The Lisp prompt's banner and the line it waits at, cell for cell what
/// `src/core/repl.js` prints so a screen can be compared with it.
const REPL_BANNER: &[u8] = b"wdos lisp 0.1.0\n";
const LISP_PROMPT: &[u8] = b"> ";

/// The boot script a seeded machine has, and the directory a machine without one
/// loads its programs from.
const INIT_PATH: &[u8] = b"/etc/init.lisp";
const BIN_PATH: &[u8] = b"/bin";

/// Attribute bytes: low nibble foreground, high nibble background.
const ATTR_BANNER: u8 = 0x1f;
const ATTR_TEXT: u8 = 0x07;
const ATTR_GLYPHS: u8 = 0x0e;
const ATTR_FRAME: u8 = 0x0b;
const ATTR_PROMPT: u8 = 0x0f;
const ATTR_CURSOR: u8 = 0x70;

/// CP437 codes for the double-line frame, and the prompt's block cursor.
const BOX_TOP_LEFT: u8 = 0xc9;
const BOX_TOP_RIGHT: u8 = 0xbb;
const BOX_BOTTOM_LEFT: u8 = 0xc8;
const BOX_BOTTOM_RIGHT: u8 = 0xbc;
const BOX_HORIZONTAL: u8 = 0xcd;
const BOX_VERTICAL: u8 = 0xba;
const BLOCK: u8 = 0xdb;

// The host's single entry point, bound to `Host#syscall` by the loader.
#[link(wasm_import_module = "env")]
extern "C" {
    fn syscall(number: i32, first: i32, second: i32, third: i32, fourth: i32) -> i32;
}

// The end of the data segment and the shadow stack, placed by the linker. The
// map's invariant is that it stays at or below `MAP_BASE`.
extern "C" {
    static __heap_base: u8;
}

/// A panic is a kernel bug, so it traps rather than pulling in `core::fmt`.
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// What the machine has on screen and what it does next.
struct State {
    cols: u32,
    rows: u32,
    chars: u32,
    attrs: u32,
    line: u32,
    heap: Heap,
    painting: bool,
    path: [u8; PATH_CAPACITY as usize],
    path_len: u32,
    step: u32,
    mode: u32,
    next_at: i32,
    printed: bool,
    cursor: bool,
    prompt_row: u32,
    prompt_column: u32,
    packed: i32,
    booted: bool,
    /// Whether the line at the prompt is waiting on a file call that is still
    /// in flight, and how long it is so the retry can re-run it.
    waiting: bool,
    wait_len: u32,
    /// The source the prompt is reading: a line that stops in the middle of a
    /// form is kept whole, so the next line can finish it. It is a heap buffer,
    /// made when the first line needs it and dropped when the session resets.
    source: u32,
    source_len: u32,
    /// Whether the last tick re-laid the plane. A grid change ends the console's
    /// editor, and the read that was waiting answers with no line: that answer is
    /// not a person giving a form up, so the prompt keeps it for one answer.
    relaid: bool,
    /// The shell command a wait stopped, and how far it got: the handle it has
    /// open and the next name to ask a directory for.
    resume: u32,
    handle: i32,
    resume_at: u32,
    /// The heap buffer a `scan` or a `read` answers into. It is a field and not a
    /// command's own array because a call's identity includes its buffer: only an
    /// attempt that names the same address joins the call already out.
    io: u32,
    /// The heap block that records the scripts this session loaded, so an image
    /// can put them back where they came from. Zero until the first one arrives.
    scripts: u32,
    /// How many scripts the record refused because it was full. The record holds
    /// twelve, so a session can lose one, and an image that lost a script must not
    /// look like one that did not.
    dropped: u32,
}

// One machine boots one kernel, and this is that machine's screen.
static mut STATE: State = State {
    cols: 0,
    rows: 0,
    chars: 0,
    attrs: 0,
    line: 0,
    heap: Heap::new(),
    painting: false,
    path: [0u8; PATH_CAPACITY as usize],
    path_len: 0,
    step: 0,
    mode: MODE_PROMPT,
    next_at: 0,
    printed: false,
    cursor: true,
    prompt_row: 0,
    prompt_column: 2,
    packed: 0,
    booted: false,
    waiting: false,
    wait_len: 0,
    source: 0,
    source_len: 0,
    relaid: false,
    resume: RESUME_NONE,
    handle: -1,
    resume_at: 2,
    io: 0,
    scripts: 0,
    dropped: 0,
};

/// The state above, borrowed for the length of one call.
fn state() -> &'static mut State {
    unsafe { &mut *core::ptr::addr_of_mut!(STATE) }
}

/// The module's memory, in bytes.
fn memory_size() -> u32 {
    core::arch::wasm32::memory_size(0) as u32 * PAGE
}

/// Where the linker put the end of the data segment and shadow stack.
fn linked_end() -> u32 {
    core::ptr::addr_of!(__heap_base) as usize as u32
}

/// Grow memory until it covers the heap base, so the whole map is addressable
/// before anything is written to it.
fn grow_to_heap_base() {
    while memory_size() < HEAP_BASE {
        if core::arch::wasm32::memory_grow(0, 1) == usize::MAX {
            core::arch::wasm32::unreachable();
        }
    }
}

/// Allocate from the heap, growing memory a page at a time until the block fits.
///
/// Answers `None` at `HEAP_LIMIT`, which the caller reports as an error value: a
/// program that allocates in a loop is told, not trapped.
pub(crate) fn heap_alloc(bytes: u32) -> Option<u32> {
    loop {
        let available = memory_size();
        if let Some(at) = state().heap.alloc(bytes, available) {
            return Some(at);
        }
        if available >= HEAP_LIMIT {
            return None;
        }
        if core::arch::wasm32::memory_grow(0, 1) == usize::MAX {
            return None;
        }
    }
}

/// The session's tables, which live above the fixed map rather than in the data
/// segment: a table in the shadow stack's region would crowd the map, and the
/// stack is pinned deep enough for the evaluator to recurse instead.
///
/// Indexes are the ones `reader.rs` and `eval.rs` agree on.
static mut TABLES: [u32; 4] = [0; 4];

/// The address of one of them, allocated on first use and kept until the heap is
/// reset. Answers `None` when the heap cannot grow that far, which the caller
/// reports as a full table.
///
/// @param index which table
/// @param bytes how much it needs
/// @returns its address, or `None`
pub(crate) fn table(index: usize, bytes: u32) -> Option<u32> {
    unsafe {
        let slot = core::ptr::addr_of_mut!(TABLES).cast::<u32>().add(index);
        if *slot == 0 {
            *slot = heap_alloc(bytes)?;
        }
        Some(*slot)
    }
}

/// Forget where the tables were, so the next use allocates them again. Only a
/// heap reset needs this: everything that was allocated is about to be handed out
/// at the same addresses.
fn tables_reset() {
    unsafe {
        let bases = core::ptr::addr_of_mut!(TABLES).cast::<u32>();
        for index in 0..4 {
            *bases.add(index) = 0;
        }
    }
}

/// Reset the heap, and forget everything that indexes into it.
///
/// The session's tables are the heap's first allocations, so a reset hands their
/// addresses out again: a session that kept its counters would read the next
/// session's values through them, and a half-cleared one would read whatever the
/// reallocation left behind. The reset and the forgetting happen together here,
/// and this is the kernel's only caller of `Heap::reset`.
fn reset_heap() {
    state().heap.reset();
    tables_reset();
    crate::eval::session_forget();
    log_forget();
    // The command a wait was in the middle of went with the heap: its buffer was an
    // allocation, and the next session starts with nothing open.
    clear_resume();
    state().io = 0;
    // The record of loaded scripts was an allocation too, and the next session
    // starts with nothing recorded until it loads something itself.
    state().scripts = 0;
    state().dropped = 0;
}

/// One syscall with four arguments. Only `scan` passes a capacity there;
/// everything else answers zero.
pub(crate) fn ask4(number: i32, first: i32, second: i32, third: i32, fourth: i32) -> i32 {
    unsafe { syscall(number, first, second, third, fourth) }
}

/// One syscall with three arguments.
pub(crate) fn ask(number: i32, first: i32, second: i32, third: i32) -> i32 {
    ask4(number, first, second, third, 0)
}

/// The answer a file call gives while the host is still working on it, from
/// `src/fs/status.js`.
const PENDING: i32 = -1;

/// The calls a line's log answers for, mirrored from `src/os/abi.js`: the file
/// calls `open` through `mkdir`, and the image's two, which a `save` or a
/// `restore` makes after the ones that brought the bytes.
const FILE_FIRST: i32 = 8;
const FILE_LAST: i32 = 19;

/// Where a `read`'s buffer and a `scan`'s buffer sit in a call's arguments.
const READ_BUFFER: usize = 1;
const SCAN_BUFFER: usize = 2;

/// File calls one line may log before it stops being replayable. A prompt line
/// that makes more than this is a program, and a program that waits is told
/// `(errno pending)` rather than replayed wrongly.
const LOG_ENTRIES: usize = 64;

/// Bytes of `read` and `scan` answers one line may keep.
const LOG_BYTES: u32 = 32 * 1024;

/// One file call a line has made: what it asked, what it answered, and where the
/// bytes it produced sit in the log's arena.
#[derive(Clone, Copy)]
struct Logged {
    number: i32,
    args: [i32; 4],
    answer: i32,
    at: u32,
    len: u32,
}

/// The calls the current line has made, in the order it made them.
static mut LOG: [Logged; LOG_ENTRIES] = [Logged {
    number: 0,
    args: [0; 4],
    answer: 0,
    at: 0,
    len: 0,
}; LOG_ENTRIES];

/// How many of those entries are real, how far the current attempt has replayed
/// them, and how much of the arena they use.
static mut LOG_LEN: usize = 0;
static mut LOG_CURSOR: usize = 0;
static mut LOG_BYTES_AT: u32 = 0;
static mut LOG_BYTES_USED: u32 = 0;

/// Whether the log can no longer answer for the line, because a table or the
/// arena filled, and whether a call is still out.
static mut LOG_STUCK: bool = false;
static mut WAITING: bool = false;

/// Start a line: nothing the last one answered is remembered.
pub(crate) fn line_begin() {
    unsafe {
        *core::ptr::addr_of_mut!(LOG_LEN) = 0;
        *core::ptr::addr_of_mut!(LOG_CURSOR) = 0;
        *core::ptr::addr_of_mut!(LOG_BYTES_USED) = 0;
        *core::ptr::addr_of_mut!(LOG_STUCK) = false;
        *core::ptr::addr_of_mut!(WAITING) = false;
    }
}

/// Start the same line again: replay what it has already answered, and ask again
/// for the call it stopped on.
pub(crate) fn line_rewind() {
    unsafe {
        *core::ptr::addr_of_mut!(LOG_CURSOR) = 0;
        *core::ptr::addr_of_mut!(WAITING) = false;
    }
}

/// @returns whether a file call is still in flight, so evaluation has to stop
pub(crate) fn waiting() -> bool {
    unsafe { *core::ptr::addr_of!(WAITING) }
}

/// The arena the bytes of a line's reads and scans are kept in.
///
/// It comes from the heap, like the session's tables, so the map's fixed layout
/// is untouched. A heap reset takes it away with everything else.
///
/// @returns the arena, or `None` when the heap cannot grow that far
fn log_arena() -> Option<&'static mut [u8]> {
    unsafe {
        let at = core::ptr::addr_of_mut!(LOG_BYTES_AT);
        if *at == 0 {
            *at = heap_alloc(LOG_BYTES)?;
        }
        let base = *at;
        Some(core::slice::from_raw_parts_mut(
            base as *mut u8,
            LOG_BYTES as usize,
        ))
    }
}

/// Forget the log's arena, because the heap it came from has been reset.
fn log_forget() {
    unsafe {
        *core::ptr::addr_of_mut!(LOG_BYTES_AT) = 0;
    }
    line_begin();
}

/// Remember one call's answer, or mark the line unreplayable when the table is
/// full.
fn log_record(index: usize, number: i32, args: [i32; 4], answer: i32) {
    if index >= LOG_ENTRIES {
        unsafe { *core::ptr::addr_of_mut!(LOG_STUCK) = true };
        return;
    }
    unsafe {
        core::ptr::addr_of_mut!(LOG)
            .cast::<Logged>()
            .add(index)
            .write(Logged {
                number,
                args,
                answer,
                at: 0,
                len: 0,
            });
        *core::ptr::addr_of_mut!(LOG_LEN) = index + 1;
    }
}

/// Keep the bytes a `read` or a `scan` produced, so a replay puts them back
/// where the kernel had them.
fn log_bytes(index: usize, number: i32, args: [i32; 4], count: i32) {
    if count <= 0 || (number != SYSCALL_READ && number != SYSCALL_SCAN) {
        return;
    }

    let from = match number {
        SYSCALL_READ => args[READ_BUFFER],
        _ => args[SCAN_BUFFER],
    } as u32;
    let length = count as u32;
    let used = unsafe { *core::ptr::addr_of!(LOG_BYTES_USED) };
    if length > LOG_BYTES || used + length > LOG_BYTES || from + length > memory_size() {
        unsafe { *core::ptr::addr_of_mut!(LOG_STUCK) = true };
        return;
    }
    let Some(arena) = log_arena() else {
        unsafe { *core::ptr::addr_of_mut!(LOG_STUCK) = true };
        return;
    };

    let mut offset = 0u32;
    while offset < length {
        arena[(used + offset) as usize] = read_byte(from + offset);
        offset += 1;
    }

    unsafe {
        let slot = core::ptr::addr_of_mut!(LOG).cast::<Logged>().add(index);
        let mut entry = slot.read();
        entry.at = used;
        entry.len = length;
        slot.write(entry);
        *core::ptr::addr_of_mut!(LOG_BYTES_USED) = used + length;
    }
}

/// Put a logged run of bytes back into the buffer the call read from.
fn log_restore(entry: Logged) {
    if entry.len == 0 {
        return;
    }
    let to = match entry.number {
        SYSCALL_READ => entry.args[READ_BUFFER],
        _ => entry.args[SCAN_BUFFER],
    } as u32;
    if to + entry.len > memory_size() {
        return;
    }
    let Some(arena) = log_arena() else { return };

    let mut offset = 0u32;
    while offset < entry.len {
        write_byte(to + offset, arena[(entry.at + offset) as usize]);
        offset += 1;
    }
}

/// One file call, answered from the line's log when it has been made before.
///
/// The evaluator is recursive and synchronous, so a call the host cannot answer
/// yet cannot be resumed in place: the line is evaluated again instead, and this
/// log is what keeps the second attempt from doing the first one's work twice.
/// A call found in the log answers there and then; the call the last attempt
/// stopped on is asked again, which joins the request the host already has in
/// flight rather than starting a second one.
///
/// @param number the syscall, from `open` (8) to `unlink` (14)
/// @returns what the call answered, `-1` included
pub(crate) fn file(number: i32, first: i32, second: i32, third: i32, fourth: i32) -> i32 {
    if number != SYSCALL_WRITE_CELLS && (number < FILE_FIRST || number > FILE_LAST) {
        return ask4(number, first, second, third, fourth);
    }

    let args = [first, second, third, fourth];
    let mut index = unsafe { *core::ptr::addr_of!(LOG_CURSOR) };
    let logged = unsafe { *core::ptr::addr_of!(LOG_LEN) };

    if index < logged {
        let entry = unsafe {
            core::ptr::addr_of!(LOG)
                .cast::<Logged>()
                .add(index)
                .read()
        };
        if entry.number == number && entry.args == args {
            if entry.answer != PENDING {
                log_restore(entry);
                unsafe { *core::ptr::addr_of_mut!(LOG_CURSOR) = index + 1 };
                return entry.answer;
            }

            let answer = ask4(number, first, second, third, fourth);
            unsafe { *core::ptr::addr_of_mut!(LOG_CURSOR) = index + 1 };
            if answer == PENDING {
                unsafe { *core::ptr::addr_of_mut!(WAITING) = true };
                return PENDING;
            }
            unsafe {
                let slot = core::ptr::addr_of_mut!(LOG).cast::<Logged>().add(index);
                let mut settled = slot.read();
                settled.answer = answer;
                slot.write(settled);
            }
            log_bytes(index, number, args, answer);
            return answer;
        }

        // Not the call the log expected, so this is not the line it described:
        // forget it and run this one for real.
        unsafe {
            *core::ptr::addr_of_mut!(LOG_LEN) = 0;
            *core::ptr::addr_of_mut!(LOG_CURSOR) = 0;
        }
        index = 0;
    }

    let answer = ask4(number, first, second, third, fourth);
    if unsafe { *core::ptr::addr_of!(LOG_STUCK) } || index >= LOG_ENTRIES {
        // The line cannot be replayed, so it must not stop: the call answers
        // `(errno pending)` and the program carries on.
        unsafe { *core::ptr::addr_of_mut!(LOG_STUCK) = true };
        return answer;
    }

    log_record(index, number, args, answer);
    unsafe { *core::ptr::addr_of_mut!(LOG_CURSOR) = index + 1 };
    if answer == PENDING {
        unsafe { *core::ptr::addr_of_mut!(WAITING) = true };
    } else {
        log_bytes(index, number, args, answer);
    }
    answer
}

/// Finish a command that stopped on a wait: the next line starts from nothing. The
/// handle and the place it left are only read while `resume` names a command.
fn clear_resume() {
    state().resume = RESUME_NONE;
}

/// The heap buffer a `scan` or a `read` answers into, allocated on first use.
///
/// It is the heap's and not a command's own array because a call's identity includes
/// the buffer it answers into: the host joins a retry to the call it already has out
/// only when the retry names the same address, and a command that carries on reaches
/// its next call from a different frame than the attempt before it. Each chunk is
/// handed to the console as it arrives, so one buffer serves a file of any size.
///
/// @returns the buffer, or `None` when the heap cannot grow that far
fn io_buffer() -> Option<&'static mut [u8]> {
    let known = state().io;
    let base = if known != 0 {
        known
    } else {
        let allocated = heap_alloc(OUTPUT_CAPACITY)?;
        state().io = allocated;
        allocated
    };
    Some(unsafe { core::slice::from_raw_parts_mut(base as *mut u8, OUTPUT_CAPACITY as usize) })
}

/// One file call from a shell command that carries on where it stopped.
///
/// Nothing is logged: the command is not run again from the top, so there is no
/// second attempt for a logged answer to feed. `-1` is the wait itself — it sets
/// `waiting()`, and `finish_command` keeps the line for the attempt that takes the
/// answer from the request the host already has in flight.
fn shell_file(number: i32, first: i32, second: i32, third: i32, fourth: i32) -> i32 {
    let answer = ask4(number, first, second, third, fourth);
    if answer == PENDING {
        unsafe { *core::ptr::addr_of_mut!(WAITING) = true };
    }
    answer
}

/// Copy a path into the NUL-terminated buffer a syscall reads.
///
/// @param path where the bytes are
/// @param length how many of them there are
/// @param staged the buffer, one byte longer than the longest path
fn stage(path: &[u8], length: usize, staged: &mut [u8]) {
    let mut index = 0;
    while index < length && index < staged.len() - 1 {
        staged[index] = path[index];
        index += 1;
    }
    staged[index] = 0;
}

/// Write one byte of linear memory.
fn write_byte(address: u32, value: u8) {
    unsafe { (address as *mut u8).write_volatile(value) }
}

/// Read one byte of linear memory.
fn read_byte(address: u32) -> u8 {
    unsafe { (address as *const u8).read_volatile() }
}

/// Write one cell. A cell outside the grid is dropped rather than clamped, so a
/// small screen costs a step some detail instead of a trap.
fn put(column: u32, row: u32, code: u8, attribute: u8) {
    let current = state();
    if !current.painting || column >= current.cols || row >= current.rows {
        return;
    }
    let index = row * current.cols + column;
    write_byte(current.chars + index, code);
    write_byte(current.attrs + index, attribute);
}

/// Write text into the plane, one byte per character.
fn text_at(column: u32, row: u32, bytes: &[u8], attribute: u8) -> u32 {
    let mut offset = 0;
    while offset < bytes.len() {
        put(column + offset as u32, row, bytes[offset], attribute);
        offset += 1;
    }
    column + bytes.len() as u32
}

/// Write an unsigned decimal into the plane; returns the column after it.
fn number_at(mut column: u32, row: u32, mut value: u32, attribute: u8) -> u32 {
    let mut digits = [0u8; 10];
    let mut length = 0;

    loop {
        digits[length] = b'0' + (value % 10) as u8;
        value /= 10;
        length += 1;
        if value == 0 {
            break;
        }
    }

    let mut left = length;
    while left > 0 {
        left -= 1;
        put(column, row, digits[left], attribute);
        column += 1;
    }
    column
}

/// Fill one row with a repeated code.
fn fill_row(row: u32, code: u8, attribute: u8) {
    let cols = state().cols;
    let mut column = 0;
    while column < cols {
        put(column, row, code, attribute);
        column += 1;
    }
}

/// Ask the host to copy the planes onto the screen.
fn present() {
    let current = state();
    if !current.painting {
        return;
    }
    let chars = current.chars;
    let attrs = current.attrs;
    ask(SYSCALL_PRESENT, chars as i32, attrs as i32, 0);
}

/// Step 1: a blue banner bar, and the grid the kernel was given.
fn step_banner() {
    fill_row(0, 0x20, ATTR_BANNER);
    let column = text_at(0, 0, b"wdos sanity 0.1.0 (abi ", ATTR_BANNER);
    let column = number_at(column, 0, ABI_VERSION as u32, ATTR_BANNER);
    text_at(column, 0, b")", ATTR_BANNER);

    let column = text_at(0, 1, b"grid: ", ATTR_TEXT);
    let current = state();
    let column = number_at(column, 1, current.cols, ATTR_TEXT);
    let column = text_at(column, 1, b" x ", ATTR_TEXT);
    let column = number_at(column, 1, current.rows, ATTR_TEXT);
    text_at(column, 1, b" cells", ATTR_TEXT);
}

/// Step 2: the printable half of CP437, in yellow, wrapped at the grid's width.
fn step_glyphs() {
    let current = state();
    let cols = current.cols;
    let rows = current.rows;
    let mut index = 0;
    let mut code = 0x20u8;
    while code <= 0x7f {
        let row = 2 + index / cols;
        if row >= rows {
            break;
        }
        put(index % cols, row, code, ATTR_GLYPHS);
        index += 1;
        if code == 0x7f {
            break;
        }
        code += 1;
    }
}

/// Step 3: a double-line frame around the screen's working area.
fn step_frame() {
    let current = state();
    let cols = current.cols;
    let rows = current.rows;
    if rows < 2 {
        return;
    }
    let bottom = rows - 2;
    if bottom <= FRAME_TOP + 1 {
        return;
    }
    let last = cols - 1;

    let mut column = 0;
    while column < cols {
        put(column, FRAME_TOP, BOX_HORIZONTAL, ATTR_FRAME);
        put(column, bottom, BOX_HORIZONTAL, ATTR_FRAME);
        column += 1;
    }
    let mut row = FRAME_TOP;
    while row <= bottom {
        put(0, row, BOX_VERTICAL, ATTR_FRAME);
        put(last, row, BOX_VERTICAL, ATTR_FRAME);
        row += 1;
    }

    put(0, FRAME_TOP, BOX_TOP_LEFT, ATTR_FRAME);
    put(last, FRAME_TOP, BOX_TOP_RIGHT, ATTR_FRAME);
    put(0, bottom, BOX_BOTTOM_LEFT, ATTR_FRAME);
    put(last, bottom, BOX_BOTTOM_RIGHT, ATTR_FRAME);
    text_at(2, FRAME_TOP, b" sanity ", ATTR_FRAME);
}

/// Write `line NN` at a row, two digits.
fn write_line(row: u32, line: u32, suffix: &[u8]) {
    let column = text_at(2, row, b"line ", ATTR_TEXT);
    // Two digits at least, so the numbers line up; a tall grid needs a third.
    let column = if line < 10 {
        put(column, row, b'0', ATTR_TEXT);
        number_at(column + 1, row, line, ATTR_TEXT)
    } else {
        number_at(column, row, line, ATTR_TEXT)
    };
    if column < state().cols {
        text_at(column, row, suffix, ATTR_TEXT);
    }
}

/// Step 4: fill the frame, then scroll its contents up one row the way a kernel
/// has to — by moving cells — and draw the row that scrolled into view.
fn step_scroll() {
    let current = state();
    let cols = current.cols;
    let rows = current.rows;
    if rows < 2 {
        return;
    }
    let bottom = rows - 2;
    if bottom <= FRAME_TOP + 2 {
        return;
    }

    let mut line = 0;
    let mut row = FRAME_TOP + 1;
    while row < bottom {
        line += 1;
        write_line(row, line, b"");
        row += 1;
    }

    row = FRAME_TOP + 1;
    while row < bottom - 1 {
        let mut column = 1;
        while column < cols - 1 {
            let source = (row + 1) * cols + column;
            let chars = state().chars;
            let attrs = state().attrs;
            put(
                column,
                row,
                read_byte(chars + source),
                read_byte(attrs + source),
            );
            column += 1;
        }
        row += 1;
    }

    let mut column = 1;
    while column < cols - 1 {
        put(column, bottom - 1, 0x20, ATTR_TEXT);
        column += 1;
    }
    write_line(bottom - 1, line + 1, b" scrolled");
}

/// Step 5: the verdict and the prompt, with the cursor left on the prompt.
fn step_prompt() {
    let current = state();
    let rows = current.rows;
    if rows < 2 {
        return;
    }
    let bottom = rows - 2;
    if bottom > FRAME_TOP + 1 {
        let row = bottom - 1;
        let mut column = 1;
        while column < state().cols - 1 {
            put(column, row, 0x20, ATTR_TEXT);
            column += 1;
        }
        text_at(2, row, b"sanity: ok", ATTR_TEXT);
    }

    draw_prompt();
}

/// Draw the prompt row: the current path and `>`, then the block the kernel
/// keeps while it waits. It blanks the row first, because the console's line
/// editor echoed the last line there, and it leaves the caret on the block for
/// `read_line`, so a resize puts the prompt back where the next line goes. A
/// path too wide for the row is cut by `put`'s bounds check, not wrapped.
fn draw_prompt() {
    let (cols, rows) = {
        let current = state();
        (current.cols, current.rows)
    };
    if rows < 1 {
        return;
    }
    let row = rows - 1;

    let mut column = 0;
    while column < cols {
        put(column, row, 0x20, ATTR_PROMPT);
        column += 1;
    }

    let (path_len, path) = {
        let current = state();
        (current.path_len as usize, current.path)
    };
    let mut index = 0;
    while index < path_len {
        put(index as u32, row, path[index], ATTR_PROMPT);
        index += 1;
    }
    put(path_len as u32, row, b'>', ATTR_PROMPT);

    let caret = path_len as u32 + 1;
    put(caret, row, BLOCK, ATTR_CURSOR);
    let current = state();
    current.prompt_row = row;
    current.prompt_column = caret;
    current.printed = false;
}

/// Print a run of cells at the console's caret, through `write_cells`.
fn write_cells(cells: &[u8]) {
    // Direct, not logged: a shell `dir` or `cat` stopped by a wait carries on from
    // the name or the byte it reached instead of running again, so nothing it has
    // printed is printed a second time — and a listing or a file of any size never
    // spends the line log's bounds on console output. The prompt's own programs
    // get the same property from the file `write` they already print through.
    ask4(
        SYSCALL_WRITE_CELLS,
        cells.as_ptr() as i32,
        cells.len() as i32,
        0,
        0,
    );
}

/// Print one line at the console's caret, ending it with a newline cell.
fn output(line: &[u8]) {
    let mut buffer = [0u8; OUTPUT_CAPACITY as usize];
    let mut length = 0;
    while length < line.len() && length + 1 < buffer.len() {
        buffer[length] = line[length];
        length += 1;
    }
    buffer[length] = b'\n';
    length += 1;
    write_cells(&buffer[..length]);
}

/// Copy the current path into `buffer` after `length` and answer the length it
/// now takes. A path is absolute and starts at `/`, so there is nothing to add
/// at the root.
fn copy_path(buffer: &mut [u8], mut length: usize) -> usize {
    let (path_len, path) = {
        let current = state();
        (current.path_len as usize, current.path)
    };
    let mut index = 0;
    while index < path_len && length < buffer.len() {
        buffer[length] = path[index];
        length += 1;
        index += 1;
    }
    length
}

/// Print the current path, as `CD` with no argument does. There is no drive
/// letter: a path is a path.
fn print_path() {
    let mut buffer = [0u8; OUTPUT_CAPACITY as usize];
    let mut length = copy_path(&mut buffer, 0);
    buffer[length] = b'\n';
    length += 1;
    write_cells(&buffer[..length]);
}

/// Print the prompt at the console's caret, without a newline, so the line editor
/// opens right after it.
fn print_prompt() {
    let mut buffer = [0u8; OUTPUT_CAPACITY as usize];
    let mut length = copy_path(&mut buffer, 0);
    buffer[length] = b'>';
    length += 1;
    write_cells(&buffer[..length]);
    state().printed = true;
}

/// Print a status the way the shell answers one: `cannot cd: -2`, then a newline.
fn print_errno(label: &[u8], errno: i32) {
    let mut buffer = [0u8; OUTPUT_CAPACITY as usize];
    let mut length = 0;
    let mut index = 0;
    while index < label.len() && length < buffer.len() {
        buffer[length] = label[index];
        length += 1;
        index += 1;
    }

    if length < buffer.len() {
        buffer[length] = b':';
        length += 1;
    }
    if length < buffer.len() {
        buffer[length] = b' ';
        length += 1;
    }

    let mut value = errno;
    if value < 0 {
        if length < buffer.len() {
            buffer[length] = b'-';
            length += 1;
        }
        value = -value;
    }

    let mut digits = [0u8; 10];
    let mut count = 0;
    loop {
        digits[count] = b'0' + (value % 10) as u8;
        count += 1;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    while count > 0 {
        count -= 1;
        if length < buffer.len() {
            buffer[length] = digits[count];
            length += 1;
        }
    }
    if length < buffer.len() {
        buffer[length] = b'\n';
        length += 1;
    }
    write_cells(&buffer[..length]);
}

/// Resolve the path a command was given against the current directory:
/// components keep their case, because the VFS is case-sensitive and `/home/trey`
/// is not `/HOME/TREY`; `.` is the directory itself and `..` walks back one.
///
/// @param args the path as typed
/// @param buffer where the absolute path is written
/// @returns its length, or zero when it does not fit
fn resolve_path(args: &[u8], buffer: &mut [u8]) -> usize {
    if buffer.is_empty() {
        return 0;
    }

    let mut length = 1;
    buffer[0] = b'/';
    if args.first() != Some(&b'/') {
        length = copy_path(buffer, 0);
        if length == 0 {
            buffer[0] = b'/';
            length = 1;
        }
    }

    let mut index = 0;
    while index < args.len() {
        let start = index;
        while index < args.len() && args[index] != b'/' {
            index += 1;
        }
        let part = &args[start..index];
        index += 1;
        if part.is_empty() || (part.len() == 1 && part[0] == b'.') {
            continue;
        }
        if part.len() == 2 && part[0] == b'.' && part[1] == b'.' {
            while length > 1 && buffer[length - 1] != b'/' {
                length -= 1;
            }
            if length > 1 {
                length -= 1;
            }
            continue;
        }
        // The root is already `/`, so a component below it adds none.
        let separator = if length > 0 && buffer[length - 1] == b'/' { 0 } else { 1 };
        if length + separator + part.len() > buffer.len() {
            return 0;
        }
        if separator == 1 {
            buffer[length] = b'/';
            length += 1;
        }
        let mut at = 0;
        while at < part.len() {
            buffer[length] = part[at];
            length += 1;
            at += 1;
        }
    }
    length
}

/// `CD`: with no argument print the current directory; otherwise resolve the
/// path against the current one and move the prompt into what the filesystem
/// answers.
fn change_directory(args: &[u8]) {
    if args.is_empty() {
        print_path();
        return;
    }

    let mut buffer = [0u8; PATH_CAPACITY as usize];
    let length = resolve_path(args, &mut buffer);
    if length == 0 {
        print_errno(b"cannot cd", -7);
        return;
    }

    let status = probe_directory(&buffer, length);
    if waiting() {
        // The listing has not answered: the command runs again with what it
        // already knows, and the prompt waits with it.
        return;
    }
    if status < 0 {
        print_errno(b"cannot cd", status);
        return;
    }

    let current = state();
    let mut at = 0;
    current.path_len = length as u32;
    while at < length {
        current.path[at] = buffer[at];
        at += 1;
    }
}

/// Ask the filesystem about a path: a directory answers its first entry to
/// `scan`, a file answers `-3`, and a path that is not there answers `-2`. One
/// call is both the existence check and the kind check.
fn probe_directory(path: &[u8], length: usize) -> i32 {
    let mut staged = [0u8; PATH_CAPACITY as usize + 1];
    stage(path, length, &mut staged);

    // Every call goes through the log, so the command can be run again: an
    // answer that is still out stops the command here, and the handle it opened
    // stays open for the attempt that asks again.
    let fd = file(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0, 0);
    if waiting() || fd < 0 {
        return fd;
    }

    let mut one = [0u8; 1];
    let scanned = file(SYSCALL_SCAN, fd, 0, one.as_mut_ptr() as i32, 1);
    if waiting() {
        return scanned;
    }
    file(SYSCALL_CLOSE, fd, 0, 0, 0);
    if scanned < 0 {
        scanned
    } else {
        0
    }
}

/// `DIR`: open the directory the prompt is in and list it.
fn list_directory() {
    let (path_len, path) = {
        let current = state();
        (current.path_len as usize, current.path)
    };
    let mut staged = [0u8; PATH_CAPACITY as usize + 1];
    stage(&path, path_len, &mut staged);

    let fd = shell_file(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0, 0);
    if waiting() {
        return;
    }
    if fd < 0 {
        print_errno(b"cannot dir", fd);
        return;
    }

    let current = state();
    current.resume = RESUME_DIR;
    current.handle = fd;
    current.resume_at = 2;
    list_names();
}

/// Print the names `scan` hands back for the directory the prompt is in, one per
/// line, in the provider's order, then close it. `.` and `..` belong to the
/// filesystem, not to a listing, so they are skipped; an empty directory prints
/// nothing at all and is not an error.
///
/// A listing is one call per name, so a directory of any size is one call at a
/// time: a name that has not arrived leaves the handle open and the place after the
/// last name printed, and the attempt that asks again starts there. Nothing is
/// replayed and nothing is remembered but the place, so a long listing cannot
/// outgrow the line log and stop part-way through.
fn list_names() {
    let fd = state().handle;

    let Some(buffer) = io_buffer() else {
        print_errno(b"cannot dir", -7);
        close_handle();
        return;
    };
    let at_buffer = buffer.as_mut_ptr() as i32;
    let capacity = (OUTPUT_CAPACITY - 1) as i32;

    loop {
        let entry = state().resume_at;
        let count = shell_file(SYSCALL_SCAN, fd, entry as i32, at_buffer, capacity);
        if waiting() {
            // The next name has not arrived: the command stops with the handle
            // open, and the place in the state is the name to ask for again.
            return;
        }
        if count <= 0 {
            break;
        }
        let count = count as usize;
        buffer[count] = b'\n';
        write_cells(&buffer[..count + 1]);
        state().resume_at = entry + 1;
    }

    close_handle();
}

/// `CAT`: copy a file to the console, a chunk at a time. The path resolves
/// against the current directory the way `cd` does, and a chunk that has not
/// arrived stops the command with the file open: the attempt that asks again reads
/// on from the byte the last chunk ended at, so a file of any size is safe on a
/// mount that answers late.
fn print_file(args: &[u8]) {
    if args.is_empty() {
        output(b"CAT needs a file name");
        return;
    }

    let mut path = [0u8; PATH_CAPACITY as usize];
    let length = resolve_path(args, &mut path);
    if length == 0 {
        print_errno(b"cannot cat", -7);
        return;
    }

    let mut staged = [0u8; PATH_CAPACITY as usize + 1];
    stage(&path, length, &mut staged);

    let fd = shell_file(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0, 0);
    if waiting() {
        return;
    }
    if fd < 0 {
        print_errno(b"cannot cat", fd);
        return;
    }

    let current = state();
    current.resume = RESUME_CAT;
    current.handle = fd;
    copy_file();
}

/// Copy what is left of the file the current command has open, a chunk at a time,
/// then close it.
///
/// Each chunk goes to the console as it arrives and the handle's offset has already
/// moved past it, so nothing here depends on a chunk being remembered: a `read`
/// that is still out stops the copy, and the retry reads the bytes that come next.
fn copy_file() {
    let fd = state().handle;

    let Some(buffer) = io_buffer() else {
        print_errno(b"cannot cat", -7);
        close_handle();
        return;
    };
    let at_buffer = buffer.as_mut_ptr() as i32;
    let capacity = (OUTPUT_CAPACITY - 1) as i32;

    loop {
        let count = shell_file(SYSCALL_READ, fd, at_buffer, capacity, 0);
        if waiting() {
            return;
        }
        if count < 0 {
            print_errno(b"cannot cat", count);
            break;
        }
        if count == 0 {
            break;
        }
        write_cells(&buffer[..count as usize]);
    }

    close_handle();
}

/// Close the handle a stopped command left open and finish the command. A `close`
/// that has not answered keeps it stopped: the fd is the only argument that call
/// has, so the retry joins the close already in flight.
fn close_handle() {
    let fd = state().handle;
    state().resume = RESUME_CLOSE;
    shell_file(SYSCALL_CLOSE, fd, 0, 0, 0);
    if waiting() {
        return;
    }
    clear_resume();
}

/// Run one line the prompt read: split it into a command name and its arguments
/// and hand it to the command table. An empty line just asks for the next one.
///
/// Answers whether the command took the screen. A screen program prints its own
/// prompt when it hands the screen back, so the shell must not print one over the
/// top of it — that would scroll the console the program just painted.
fn run_line(length: u32) -> bool {
    let start = state().line;
    let mut text = [0u8; LINE_CAPACITY as usize];
    let mut size = 0;
    while size < length as usize && size < text.len() {
        text[size] = read_byte(start + size as u32);
        size += 1;
    }

    let mut first = 0;
    while first < size && text[first] == b' ' {
        first += 1;
    }
    let mut last = size;
    while last > first && text[last - 1] == b' ' {
        last -= 1;
    }
    if first == last {
        return false;
    }

    let mut end = first;
    while end < last && text[end] != b' ' {
        end += 1;
    }
    let mut name = [0u8; 8];
    let mut name_len = 0;
    while first < end && name_len < name.len() {
        name[name_len] = text[first].to_ascii_uppercase();
        name_len += 1;
        first += 1;
    }

    let mut arg_start = end;
    while arg_start < last && text[arg_start] == b' ' {
        arg_start += 1;
    }
    let args = &text[arg_start..last];

    if name_len == 4 && name[..4] == *b"LISP" {
        start_lisp();
        return true;
    } else if name_len == 2 && name[0] == b'C' && name[1] == b'D' {
        change_directory(args);
    } else if name_len == 3 && name[0] == b'D' && name[1] == b'I' && name[2] == b'R' {
        list_directory();
    } else if name_len == 3 && name[..3] == *b"CAT" {
        print_file(args);
    } else if name_len == 6 && name[..6] == *b"SANITY" {
        start_demo();
        return true;
    } else {
        output(b"Bad command or file name");
    }
    false
}

/// Hand the console to the Lisp prompt: blank it, forget the last session's
/// definitions, give the session the filesystem, run what the machine boots and
/// ask for the first line.
fn start_lisp() {
    ask(SYSCALL_CLEAR, 0, 0, 0);
    crate::eval::wdos_session_reset();
    let installed = crate::eval::wdos_install_files();
    if installed < 0 {
        print_failure();
    }
    write_cells(REPL_BANNER);
    boot_scripts();
    write_cells(LISP_PROMPT);

    let current = state();
    current.mode = MODE_LISP;
    current.printed = true;
    current.waiting = false;
    current.wait_len = 0;
}

/// Run `/etc/init.lisp`; with no script, run the programs in `/bin`; with neither,
/// take the same Lisp from the standard library. Every branch is a file a person
/// can read and edit, which is what makes the boot script a manifest.
fn boot_scripts() {
    if boot_script(INIT_PATH) {
        return;
    }
    if boot_programs() {
        return;
    }
    let outcome = crate::eval::wdos_library();
    print_outcome(outcome);
}

/// Read a script into the input buffer and evaluate it, answering whether the
/// file was there at all.
///
/// @param path the script's path
/// @returns whether it was read
fn boot_script(path: &[u8]) -> bool {
    let length = read_into_input(path);
    if length < 0 {
        return false;
    }
    // The script goes into the input buffer, which the next one fills again: a
    // copy in the heap is what lets an image carry it.
    keep_script(path, length as u32);
    print_outcome(crate::eval::wdos_boot(length as u32));
    true
}

/// Read every `.lisp` in `/bin`, in the order the directory lists them, as the
/// fallback for a machine whose boot script is missing.
///
/// @returns whether `/bin` was there to read
fn boot_programs() -> bool {
    let fd = open_path(BIN_PATH);
    if fd < 0 {
        return false;
    }

    let mut buffer = [0u8; OUTPUT_CAPACITY as usize];
    let mut entry = 2;
    loop {
        let count = ask4(
            SYSCALL_SCAN,
            fd,
            entry,
            buffer.as_mut_ptr() as i32,
            (OUTPUT_CAPACITY - 1) as i32,
        );
        if count <= 0 {
            break;
        }
        let count = count as usize;
        entry += 1;
        if count < 6 || &buffer[count - 5..count] != b".lisp" {
            continue;
        }

        let mut path = [0u8; PATH_CAPACITY as usize];
        let mut length = 0usize;
        for byte in BIN_PATH {
            path[length] = *byte;
            length += 1;
        }
        path[length] = b'/';
        length += 1;
        let mut index = 0usize;
        while index < count && length + 1 < path.len() {
            path[length] = buffer[index];
            length += 1;
            index += 1;
        }
        boot_script(&path[..length]);
    }
    ask(SYSCALL_CLOSE, fd, 0, 0);
    true
}

/// Open a path for reading.
///
/// @param path the absolute path
/// @returns the handle, or a negative status
fn open_path(path: &[u8]) -> i32 {
    let mut staged = [0u8; PATH_CAPACITY as usize];
    let mut length = 0usize;
    while length < path.len() && length + 1 < staged.len() {
        staged[length] = path[length];
        length += 1;
    }
    staged[length] = 0;
    ask(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0)
}

/// Read a whole file into the input buffer.
///
/// @param path the absolute path
/// @returns how many bytes it took, or a negative status
fn read_into_input(path: &[u8]) -> i32 {
    let fd = open_path(path);
    if fd < 0 {
        return fd;
    }

    let capacity = crate::reader::INPUT_CAPACITY - 1;
    let at = crate::wdos_in();
    let mut total = 0u32;
    loop {
        let room = capacity - total as usize;
        if room == 0 {
            break;
        }
        let count = ask4(
            SYSCALL_READ,
            fd,
            (at + total) as i32,
            room as i32,
            0,
        );
        if count <= 0 {
            break;
        }
        total += count as u32;
    }
    ask(SYSCALL_CLOSE, fd, 0, 0);
    total as i32
}

/// Print what one evaluation answered: its lines, or the words of its failure.
///
/// @param outcome what the evaluator returned
fn print_outcome(outcome: i32) {
    if outcome > 0 {
        ask(SYSCALL_WRITE_CELLS, crate::wdos_out() as i32, outcome, 0);
    }
    if outcome < 0 {
        print_failure();
    }
}

/// Wait for a line at the Lisp prompt: evaluate it, print what it produced, and
/// ask again. A failed form prints its message and the prompt returns, so a typo
/// costs a line and never the session.
fn lisp_tick() -> i32 {
    // A line whose file call was still out stops the prompt: no editor is read
    // and nothing is painted, so the retry below is the only thing that runs.
    if state().waiting {
        let length = state().wait_len;
        // The line is being run again, not waited on: a word that asked the
        // prompt to wait (`save` takes its image before it touches the file) must
        // not read this as a call still out, and the log must not keep the call
        // that has just answered marked as out.
        state().waiting = false;
        crate::line_rewind();
        // A `restore` that has its handle and its place carries on from them: an
        // image is more than the log can carry.
        if state().resume == RESUME_IMAGE {
            return finish_line(Some(resume_image()));
        }
        return finish_line(eval_source(length, true));
    }

    let line = state().line;
    let count = ask(SYSCALL_READ_LINE, line as i32, LINE_CAPACITY as i32, CARET_ORIGIN);
    if count == 0 || count == READ_LINE_UNAVAILABLE {
        // Still typing, or a console with no line editor: paint nothing, or the
        // editor's echoed line would be erased by the repaint.
        return 0;
    }
    if count > 0 {
        state().relaid = false;
        let Some(total) = append_line(count as u32) else {
            // The form will not fit: what was typed is not kept, and the prompt
            // says so once and asks again.
            state().source_len = 0;
            write_cells(FORM_TOO_LONG);
            write_cells(LISP_PROMPT);
            return 1;
        };
        state().wait_len = total;
        // A form can be split over lines: while the source stops in the middle of
        // one, the prompt asks for the rest instead of answering it.
        if crate::eval::incomplete_source(state().source, total) == 1 {
            write_cells(LISP_MORE);
            return 1;
        }
        return finish_line(eval_source(total, false));
    }

    // Escape, or Enter on nothing. A form that is still being read is given up
    // on, which reports what is missing — unless the console ended the read
    // itself on a grid change, which is no line of a person's and must not throw
    // away what was typed. With nothing in hand the prompt already on screen is
    // the one we want, so it is rewritten from column 0 rather than appended.
    let total = state().source_len;
    if total > 0 {
        if state().relaid {
            // The re-lay wrote the continuation prompt already.
            state().relaid = false;
            return 1;
        }
        state().wait_len = total;
        return finish_line(eval_source(total, false));
    }
    write_cells(b"\r> ");
    1
}

/// Print what a line produced and put the prompt back, or keep the line for
/// another tick when a call it made has not settled yet.
///
/// @param outcome what evaluation answered, or `None` for a line the prompt
///   itself answered (`exit`, `reset`)
/// @returns one painted tick, or zero when there was nothing new to paint
fn finish_line(outcome: Option<i32>) -> i32 {
    match outcome {
        None => {
            state().source_len = 0;
            write_cells(LISP_PROMPT);
            1
        }
        Some(code) if code == crate::eval::ERR_WAIT => {
            state().waiting = true;
            0
        }
        Some(code) => {
            state().waiting = false;
            state().source_len = 0;
            print_outcome(code);
            write_cells(LISP_PROMPT);
            1
        }
    }
}

/// Add the line the editor just took to the source the prompt is reading, with a
/// newline between two typed lines so a token cannot run into the next.
///
/// @param length how many bytes the line holds
/// @returns the source's new length, or `None` when it will not fit
fn append_line(length: u32) -> Option<u32> {
    let current = state();
    if current.source == 0 {
        current.source = heap_alloc(SOURCE_CAPACITY)?;
    }

    let room = core::cmp::min(SOURCE_CAPACITY, crate::reader::INPUT_CAPACITY as u32);
    let mut total = current.source_len;
    if total > 0 {
        if total + 1 > room {
            return None;
        }
        write_byte(current.source + total, b'\n');
        total += 1;
    }
    if total + length > room {
        return None;
    }

    let line = current.line;
    let mut index = 0u32;
    while index < length {
        write_byte(current.source + total + index, read_byte(line + index));
        index += 1;
    }
    current.source_len = total + length;
    Some(total + length)
}

/// Answer the source the prompt has in hand: the words `exit` and `reset` first,
/// then the evaluator, which reads the source out of the input buffer.
///
/// Six words answer before the session sees the line, and none is one the
/// prototype's machine knows: `exit` hands the console back to the shell,
/// `reset` starts the session over, which is the only way back from a session
/// whose tables are full short of reloading the page, `save <path>` and
/// `restore <path>` carry the session out to a file and back, and
/// `compile <script> <module>` and `run <module>` take a program out of the
/// interpreter: the first writes a `wasm32` module of a script, the second runs
/// one. A Lisp program never reads any of them as symbols, because the prompt
/// answers first.
///
/// `save`, `restore`, `compile` and `run` read or write a file, so a mount that
/// answers late stops them the way it stops a line of Lisp: the word answers
/// `ERR_WAIT`, the prompt keeps the line, and the next tick runs it again from its
/// start while the log answers the calls it already made. That is what makes
/// `/home` — the store a page mounts — a path these words can use.
///
/// @param length how many bytes of the source the prompt has read
/// @param retry whether this is the same source asked again after a wait
/// @returns what evaluation answered, or `None` for `exit`, `reset` and the words
///   that only print a line of their own
fn eval_source(length: u32, retry: bool) -> Option<i32> {
    let start = state().source;
    let capacity = crate::reader::INPUT_CAPACITY as u32;
    let mut size = 0u32;
    while size < length && size < capacity {
        write_byte(crate::wdos_in() + size, read_byte(start + size));
        size += 1;
    }

    let mut first = 0u32;
    while first < size && read_byte(crate::wdos_in() + first) == b' ' {
        first += 1;
    }
    let mut last = size;
    while last > first && read_byte(crate::wdos_in() + last - 1) == b' ' {
        last -= 1;
    }
    let line = crate::wdos_in() + first;
    let end = crate::wdos_in() + last;

    if retry {
        // The line runs again whole. A word re-enters its own code and the log
        // answers the calls already made; a line of Lisp re-enters the evaluator,
        // which reads the same log.
        if let Some((at, path_len)) = after_word(line, end, b"save ") {
            crate::line_rewind();
            return Some(save_image(at, path_len));
        }
        if let Some((at, path_len)) = after_word(line, end, b"restore ") {
            crate::line_rewind();
            return Some(restore_image(at, path_len));
        }
        if let Some((at, path_len)) = after_word(line, end, b"compile ") {
            crate::line_rewind();
            return Some(compile_script(at, path_len));
        }
        if let Some((at, path_len)) = after_word(line, end, b"run ") {
            crate::line_rewind();
            return Some(run_module_line(at, path_len));
        }
        return Some(crate::eval::wdos_retry(size));
    }

    // The prompt is answering this source now: whatever happens next starts a
    // new one.
    state().source_len = 0;

    if last - first == 4 && words_at(crate::wdos_in() + first, b"exit") {
        shell();
        let current = state();
        current.mode = MODE_PROMPT;
        current.printed = false;
        return None;
    }
    if last - first == 5 && words_at(crate::wdos_in() + first, b"reset") {
        reset_session();
        return None;
    }

    // An image can only be reached from the prompt: `save <path>` writes the
    // session, `restore <path>` reads it back. Both touch a file, so both can wait.
    if let Some((at, path_len)) = after_word(line, end, b"save ") {
        crate::line_begin();
        return Some(save_image(at, path_len));
    }
    if let Some((at, path_len)) = after_word(line, end, b"restore ") {
        crate::line_begin();
        return Some(restore_image(at, path_len));
    }

    // A program can leave the interpreter: `compile` writes a module of a script,
    // `run` runs one through the host. Both read a file, so the log starts before
    // they do and their answer can be a wait.
    if let Some((at, path_len)) = after_word(line, end, b"compile ") {
        crate::line_begin();
        return Some(compile_script(at, path_len));
    }
    if let Some((at, path_len)) = after_word(line, end, b"run ") {
        crate::line_begin();
        return Some(run_module_line(at, path_len));
    }

    Some(crate::eval::wdos_repl(size))
}

/// What the prompt says when its session has been started over.
const SESSION_RESET: &[u8] = b"session reset\n";

/// What the prompt says when it started the session over for an image.
const SESSION_RESTART: &[u8] = b"session started over\n";

/// Start the prompt's session over: the heap and the tables that index it go
/// back to what they were before boot, the filesystem bindings and the boot
/// scripts are made again, and the editor gets a fresh line buffer. It is the
/// reset `wdos_session_reset` is the host's face of, reached from the prompt as
/// `reset` — before it, a session that filled its tables answered definitions
/// again only after a reload.
///
/// The console keeps every row it has printed; only what the session knew goes.
fn reset_session() {
    if !begin_session() {
        return;
    }
    write_cells(SESSION_RESET);
}

/// Put the session's heap back where a boot leaves it: the typed line first, then
/// the reader's tables, the file bindings and what the boot scripts define.
///
/// Nothing is printed. A restore counts on this being exactly what a boot does,
/// down to the addresses of the buffers, because that is what an image's bytes
/// expect.
///
/// @returns whether there was room for the typed line
fn begin_session() -> bool {
    reset_heap();

    // The line comes off the heap before anything the boot allocates, exactly as a
    // boot does it.
    let Some(line) = heap_alloc(LINE_CAPACITY) else {
        return false;
    };
    state().line = line;

    if crate::eval::wdos_install_files() < 0 {
        print_failure();
    }
    boot_scripts();

    let current = state();
    current.waiting = false;
    current.wait_len = 0;
    // The heap was reset, so the source buffer it held is gone with it; the next
    // line makes a new one.
    current.source = 0;
    current.source_len = 0;
    current.relaid = false;
    true
}

/// @param at where a word starts in module memory
/// @param word the bytes to compare with
/// @returns whether the bytes there are that word
fn words_at(at: u32, word: &[u8]) -> bool {
    let mut index = 0usize;
    while index < word.len() {
        if read_byte(at + index as u32) != word[index] {
            return false;
        }
        index += 1;
    }
    true
}

/// Where a host stages an image: above the heap's limit, so the heap can never
/// reach it and an image never lands on the bytes it carries.
pub const IMAGE_STAGE: u32 = crate::memory::HEAP_LIMIT;

/// The four bytes an image starts with, so a file a person opens is not read as
/// one.
const IMAGE_MAGIC: [u8; 4] = *b"WDI1";

/// An image's header: its magic, then thirteen words.
const IMAGE_HEADER: u32 = 56;

/// The most room an image's file section gets, right after the session part it
/// follows. A session that wrote more than this is saved with the files that fit,
/// and the section says how many it left out, as the script record does.
const IMAGE_FILES_ROOM: u32 = 1024 * 1024;

/// The section's own words: how many files it had no room for, and its count.
const FILE_SECTION_HEAD: u32 = 8;

/// How many scripts one session can remember for an image to put back.
const SCRIPT_CAPACITY: u32 = 12;

/// How many scripts the record can name as ones it could not hold. A session
/// that loses more than this counts them and names the first of them.
const SCRIPT_LOST: u32 = 8;

/// What one entry takes in the record: the text's address and length, the path's
/// length, and the path itself with room for a terminator.
const SCRIPT_ENTRY: u32 = 12 + PATH_CAPACITY;

/// The record's first word, so an image of another layout is refused rather than
/// read as this one. `SCR2`: the second shape this record has had.
const SCRIPT_MAGIC: u32 = 0x53435232;

/// Where the scripts the record refused start in it.
const SCRIPT_LOST_AT: u32 = 12 + SCRIPT_CAPACITY * SCRIPT_ENTRY;

/// The record's size: its magic, the count it holds, the count it lost, the
/// entries, then the paths of the scripts it could not hold.
const SCRIPT_RECORD: u32 = SCRIPT_LOST_AT + SCRIPT_LOST * PATH_CAPACITY;

/// Grow memory until it covers `end`.
///
/// @param end the first byte the caller needs
/// @returns whether the memory now covers it
fn grow_to(end: u32) -> bool {
    while memory_size() < end {
        if core::arch::wasm32::memory_grow(0, 1) == usize::MAX {
            return false;
        }
    }
    true
}

/// @param at where in linear memory
/// @returns the little-endian word there
fn read_word(at: u32) -> u32 {
    let mut value = 0u32;
    let mut index = 0u32;
    while index < 4 {
        value |= u32::from(read_byte(at + index)) << (index * 8);
        index += 1;
    }
    value
}

/// @param at where in linear memory
/// @param value the word to write there, little-endian
fn write_word(at: u32, value: u32) {
    let mut index = 0u32;
    while index < 4 {
        write_byte(at + index, ((value >> (index * 8)) & 0xFF) as u8);
        index += 1;
    }
}

/// The block a session records the scripts it loaded in, made when the first one
/// arrives.
///
/// It is a heap allocation, so an image's heap section already carries it and the
/// header only has to say where it sits.
///
/// @returns where the block is, or `None` when the heap is full
fn script_record() -> Option<u32> {
    let current = state();
    if current.scripts != 0 {
        return Some(current.scripts);
    }
    let block = heap_alloc(SCRIPT_RECORD)?;
    let mut index = 0u32;
    while index < SCRIPT_RECORD {
        write_byte(block + index, 0);
        index += 1;
    }
    write_word(block, SCRIPT_MAGIC);
    current.scripts = block;
    Some(block)
}

/// Remember a script the session loaded: its path, and where its text is in the
/// heap, which is the copy an image carries.
///
/// A path the record already holds is moved to the newer text, because the last
/// load of a script is the one the session is running.
///
/// @param path the script's path, without a terminator
/// @param at where its text is in the heap
/// @param len how long the text is
fn record_script(path: &[u8], at: u32, len: u32) {
    if len == 0 || path.is_empty() || path.len() + 1 > PATH_CAPACITY as usize {
        return;
    }
    let Some(block) = script_record() else {
        return;
    };

    let count = read_word(block + 4);
    let mut slot = count;
    let mut index = 0u32;
    while index < count && index < SCRIPT_CAPACITY {
        if path_is(block + 12 + index * SCRIPT_ENTRY, path) {
            slot = index;
            break;
        }
        index += 1;
    }
    // A record that is full loses this script, and the prompt says which one: an
    // image without it is different from an image with it, and only the line tells
    // a person so.
    if slot >= SCRIPT_CAPACITY {
        keep_lost(block, path);
        return;
    }

    let entry = block + 12 + slot * SCRIPT_ENTRY;
    write_word(entry, at);
    write_word(entry + 4, len);
    write_word(entry + 8, path.len() as u32);
    let mut index = 0u32;
    while index < PATH_CAPACITY {
        let byte = if (index as usize) < path.len() {
            path[index as usize]
        } else {
            0
        };
        write_byte(entry + 12 + index, byte);
        index += 1;
    }
    if slot == count {
        write_word(block + 4, count + 1);
    }
}

/// Remember a script the record could not hold: the count of them, the path of
/// each one the record has room to name, and the line a person reads.
///
/// @param block where the record is in the heap
/// @param path the path the record refused
fn keep_lost(block: u32, path: &[u8]) {
    let named = read_word(block + 8);
    write_word(block + 8, named + 1);
    if named < SCRIPT_LOST {
        let entry = block + SCRIPT_LOST_AT + named * PATH_CAPACITY;
        let mut index = 0u32;
        while index < PATH_CAPACITY {
            let byte = if (index as usize) < path.len() {
                path[index as usize]
            } else {
                0
            };
            write_byte(entry + index, byte);
            index += 1;
        }
    }
    state().dropped += 1;
    say_dropped(path);
}

/// Say that a script did not fit in the record, and which one.
///
/// @param path the script's path
fn say_dropped(path: &[u8]) {
    let mut message = [0u8; 96];
    let mut at = 0usize;
    for byte in *b"script not recorded: " {
        push(&mut message, &mut at, byte);
    }
    for byte in path {
        push(&mut message, &mut at, *byte);
    }
    push(&mut message, &mut at, b'\n');
    write_cells(&message[..at]);
}

/// @param entry the record entry to read
/// @param path the path to compare it with
/// @returns whether the entry holds that path
fn path_is(entry: u32, path: &[u8]) -> bool {
    if read_word(entry + 8) != path.len() as u32 {
        return false;
    }
    let mut index = 0usize;
    while index < path.len() {
        if read_byte(entry + 12 + index as u32) != path[index] {
            return false;
        }
        index += 1;
    }
    true
}

/// Remember a script a program loaded with `load`: the path there is a C string,
/// and the text is already in the heap.
///
/// @param address where the path starts in the arena
/// @param at where the text is in the heap
/// @param len how long the text is
pub(crate) fn record_script_path(address: u32, at: u32, len: u32) {
    let mut path = [0u8; PATH_CAPACITY as usize];
    let mut length = 0usize;
    while length + 1 < path.len() {
        let byte = read_byte(address + length as u32);
        if byte == 0 {
            break;
        }
        path[length] = byte;
        length += 1;
    }
    record_script(&path[..length], at, len);
}

/// Keep a boot script the input buffer holds for an image: a copy in the heap is
/// what a restore can put back, and the next script fills that buffer again.
///
/// @param path the script's path
/// @param length how many bytes are in the buffer
fn keep_script(path: &[u8], length: u32) {
    if length == 0 {
        return;
    }
    let Some(copy) = heap_alloc(length) else {
        return;
    };
    let from = crate::wdos_in();
    let mut index = 0u32;
    while index < length {
        write_byte(copy + index, read_byte(from + index));
        index += 1;
    }
    record_script(path, copy, length);
}

/// The words the session of this prompt would put in an image.
///
/// @returns them, and the session's directory, which the caller writes after them
fn session_words() -> ([u32; 6], [u8; crate::eval::IMAGE_DIR_CAPACITY], u32) {
    let mut words = [0u32; 6];
    let mut dir = [0u8; crate::eval::IMAGE_DIR_CAPACITY];
    let dir_len = crate::eval::image_of_session(&mut words, &mut dir);
    (words, dir, dir_len)
}

/// How many bytes the image of this session takes: the header, the directory and
/// the heap from its base to its mark.
fn image_need() -> u32 {
    let current = state();
    let used = current.heap.mark().saturating_sub(crate::memory::HEAP_BASE);
    let (_, _, dir_len) = session_words();
    IMAGE_HEADER + dir_len + used
}

/// @returns how many bytes `wdos_image` writes, or a negative status
#[no_mangle]
pub extern "C" fn wdos_image_need() -> i32 {
    // A line whose file call is still out is not a moment to take a picture of:
    // the answer it waits for belongs to the host, not to the heap.
    if state().waiting {
        return -8;
    }
    image_need() as i32
}

/// Write the live session into the staging area: a header, the session's words
/// and directory, then the heap from its base up to its mark.
///
/// The screen is not in it, so an image restored into a window of another size is
/// legal; a handle is not in it either, so a file a program had open is not open
/// in the machine that loads it.
///
/// @returns how many bytes it wrote, or a negative status
#[no_mangle]
pub extern "C" fn wdos_image() -> i32 {
    if state().waiting {
        return -8;
    }

    let (words, dir, dir_len) = session_words();
    let need = image_need();
    if !grow_to(IMAGE_STAGE.saturating_add(need)) {
        return -5;
    }

    let order = [
        ABI_VERSION as u32,
        state().heap.mark(),
        words[0],
        words[1],
        words[2],
        words[3],
        words[4],
        words[5],
        dir_len,
        state().source,
        state().source_len,
        state().scripts,
        state().dropped,
    ];

    let mut at = IMAGE_STAGE;
    let mut index = 0usize;
    while index < IMAGE_MAGIC.len() {
        write_byte(at + index as u32, IMAGE_MAGIC[index]);
        index += 1;
    }
    at += 4;
    let mut word = 0usize;
    while word < order.len() {
        write_word(at, order[word]);
        at += 4;
        word += 1;
    }
    let mut index = 0u32;
    while index < dir_len {
        write_byte(at + index, dir[index as usize]);
        index += 1;
    }
    at += dir_len;

    let used = state().heap.mark() - crate::memory::HEAP_BASE;
    unsafe {
        core::ptr::copy_nonoverlapping(
            crate::memory::HEAP_BASE as *const u8,
            at as *mut u8,
            used as usize,
        );
    }
    need as i32
}

/// What a staged image says, once it has been checked: everything the load needs,
/// read before anything is overwritten so a bad file costs a line and not the
/// session.
struct ImageHeader {
    mark: u32,
    dir_len: u32,
    source: u32,
    source_len: u32,
    scripts: u32,
    /// How many bytes of the image are the section of files the session wrote.
    /// They follow the session part, and an image without any has none.
    files: u32,
    /// How many scripts the record refused when this image was taken: an image
    /// says so rather than passing for a whole session.
    dropped: u32,
    /// How many files the section had no room for: the image carries the ones that
    /// fit and says how many it left, so a save never fails for being too big.
    dropped_files: u32,
    session: [u32; 6],
}

/// Check the image staged at `IMAGE_STAGE` without touching anything.
///
/// @param length how many bytes the host staged
/// @returns what the image says, or the status that refuses it
fn check_image(length: u32) -> Result<ImageHeader, i32> {
    if length < IMAGE_HEADER {
        return Err(-7);
    }

    let mut index = 0u32;
    while index < 4 {
        if read_byte(IMAGE_STAGE + index) != IMAGE_MAGIC[index as usize] {
            return Err(-7);
        }
        index += 1;
    }

    let word = |number: u32| read_word(IMAGE_STAGE + 4 + number * 4);
    let mark = word(1);
    let dir_len = word(8);
    let source = word(9);
    let source_len = word(10);

    if word(0) != ABI_VERSION as u32 {
        return Err(-7);
    }
    if mark < crate::memory::HEAP_BASE || mark > crate::memory::HEAP_LIMIT {
        return Err(-7);
    }
    if dir_len > crate::eval::IMAGE_DIR_CAPACITY as u32 {
        return Err(-7);
    }
    let used = mark - crate::memory::HEAP_BASE;
    let session = IMAGE_HEADER + dir_len + used;
    if length < session {
        return Err(-7);
    }

    // What follows the session part is the files the session wrote: how many it
    // had no room for, a count, then for each of them its kind, its path and, for
    // a file, its bytes. It is checked here so an image that is cut short or
    // padded is refused before any of it is used.
    let files = length - session;
    let mut dropped_files = 0u32;
    if files > 0 {
        if files < FILE_SECTION_HEAD {
            return Err(-7);
        }
        let base = IMAGE_STAGE + session;
        dropped_files = read_word(base);
        let count = read_word(base + 4);
        if count > (files - FILE_SECTION_HEAD) / 12 {
            return Err(-7);
        }
        let mut at = FILE_SECTION_HEAD;
        let mut index = 0u32;
        while index < count {
            if at.saturating_add(8) > files {
                return Err(-7);
            }
            let kind = read_word(base + at);
            let path_len = read_word(base + at + 4);
            at += 8;
            if kind > 2 || path_len == 0 || path_len + 1 > PATH_CAPACITY {
                return Err(-7);
            }
            at = at.saturating_add(path_len);
            if at.saturating_add(4) > files {
                return Err(-7);
            }
            let data_len = read_word(base + at);
            at = at.saturating_add(4).saturating_add(data_len);
            if at > files {
                return Err(-7);
            }
            index += 1;
        }
        if at != files {
            return Err(-7);
        }
    }
    // A form being typed is part of the image only if its buffer is: an address
    // outside the heap is an image this kernel cannot trust.
    if source != 0
        && (source < crate::memory::HEAP_BASE || source.saturating_add(source_len) > mark)
    {
        return Err(-7);
    }

    // The record of loaded scripts is a heap block, so it has to sit in the heap
    // the image carries, with every script it names also inside it.
    let scripts = word(11);
    if scripts != 0 {
        let fits = scripts >= crate::memory::HEAP_BASE
            && scripts
                .checked_add(SCRIPT_RECORD)
                .is_some_and(|end| end <= mark);
        if !fits {
            return Err(-7);
        }
        let block = IMAGE_STAGE + IMAGE_HEADER + dir_len + (scripts - crate::memory::HEAP_BASE);
        if read_word(block) != SCRIPT_MAGIC {
            return Err(-7);
        }
        let count = read_word(block + 4);
        if count > SCRIPT_CAPACITY || read_word(block + 8) > SCRIPT_LOST {
            return Err(-7);
        }
        let mut index = 0u32;
        while index < count {
            let entry = block + 12 + index * SCRIPT_ENTRY;
            let at = read_word(entry);
            let len = read_word(entry + 4);
            if read_word(entry + 8) + 1 > PATH_CAPACITY
                || at < crate::memory::HEAP_BASE
                || at.saturating_add(len) > mark
            {
                return Err(-7);
            }
            index += 1;
        }
    }

    Ok(ImageHeader {
        mark,
        dir_len,
        source,
        source_len,
        scripts,
        files,
        dropped: word(12),
        dropped_files,
        session: [word(2), word(3), word(4), word(5), word(6), word(7)],
    })
}

/// Put a checked image into the map: its heap over the region a boot left, its
/// counters over the session's, and the form it was typing.
///
/// @param header what `check_image` read
/// @returns zero, or a negative status
fn load_image(header: &ImageHeader) -> i32 {
    if !grow_to(header.mark) {
        return -5;
    }

    let used = header.mark - crate::memory::HEAP_BASE;
    let heap_at = IMAGE_STAGE + IMAGE_HEADER + header.dir_len;
    unsafe {
        core::ptr::copy_nonoverlapping(
            heap_at as *const u8,
            crate::memory::HEAP_BASE as *mut u8,
            used as usize,
        );
    }

    let dir = unsafe {
        core::slice::from_raw_parts(
            (IMAGE_STAGE + IMAGE_HEADER) as *const u8,
            header.dir_len as usize,
        )
    };
    crate::eval::restore_session(&header.session, dir);

    let current = state();
    current.heap.resume(header.mark);
    current.source = header.source;
    current.source_len = header.source_len;
    current.scripts = header.scripts;
    // An image carries what the record held, not what it refused: the session that
    // loads it has dropped nothing yet.
    current.dropped = 0;
    current.waiting = false;
    current.relaid = false;
    0
}

/// Make the directories a path's own need, so a file can be written under them.
///
/// Every prefix is asked for in turn, and a directory that is already there
/// answers a status, which is no failure: a restore writes over the tree it came
/// from as often as it writes into one with nothing in it.
///
/// @param path the file's path, with its terminator
fn make_dirs(path: &[u8]) {
    let mut prefix = [0u8; PATH_CAPACITY as usize];
    let mut index = 1usize;
    while index < path.len() && path[index] != 0 {
        if path[index] == b'/' {
            let mut byte = 0usize;
            while byte < index {
                prefix[byte] = path[byte];
                byte += 1;
            }
            prefix[index] = 0;
            ask(SYSCALL_MKDIR, prefix.as_ptr() as i32, 0, 0);
        }
        index += 1;
    }
}

/// Put the scripts an image carries back into the tree, from the staged copy, so
/// the session that loads it finds them where they came from.
///
/// This runs before the session starts over, which is what lets a restore onto a
/// tree with no `/etc` boot from the image's own scripts instead of failing to.
///
/// @param header what `check_image` read
/// @returns how many of them could not be written
fn write_scripts(header: &ImageHeader) -> u32 {
    if header.scripts == 0 {
        return 0;
    }

    let heap_at = IMAGE_STAGE + IMAGE_HEADER + header.dir_len;
    let block = heap_at + (header.scripts - crate::memory::HEAP_BASE);
    let count = read_word(block + 4);
    let mut stuck = 0u32;
    let mut index = 0u32;
    while index < count && index < SCRIPT_CAPACITY {
        let entry = block + 12 + index * SCRIPT_ENTRY;
        let at = read_word(entry);
        let len = read_word(entry + 4);
        let path_len = read_word(entry + 8);
        index += 1;

        let mut path = [0u8; PATH_CAPACITY as usize];
        let mut byte = 0u32;
        while byte < path_len && byte + 1 < PATH_CAPACITY {
            path[byte as usize] = read_byte(entry + 12 + byte);
            byte += 1;
        }
        path[byte as usize] = 0;

        make_dirs(&path);
        let fd = ask(
            SYSCALL_OPEN,
            path.as_ptr() as i32,
            OPEN_WRITE | OPEN_CREATE | OPEN_TRUNCATE,
            0,
        );
        if fd < 0 {
            stuck += 1;
            continue;
        }
        let wrote = ask4(
            SYSCALL_WRITE_FILE,
            fd,
            (heap_at + (at - crate::memory::HEAP_BASE)) as i32,
            len as i32,
            0,
        );
        ask(SYSCALL_CLOSE, fd, 0, 0);
        if wrote != len as i32 {
            stuck += 1;
        }
    }
    stuck
}

/// How many bytes of a staged image are its session part, which is what a loader
/// that has already put the image's files back needs to hand the kernel.
///
/// @param length how many bytes the host staged
/// @returns the session part's length, or the status that refuses the image
#[no_mangle]
pub extern "C" fn wdos_image_session(length: i32) -> i32 {
    if length < 0 {
        return -7;
    }
    match check_image(length as u32) {
        Ok(header) => {
            (IMAGE_HEADER + header.dir_len + (header.mark - crate::memory::HEAP_BASE)) as i32
        }
        Err(status) => status,
    }
}

/// Load the image a host staged at `IMAGE_STAGE`: check it, copy its heap back
/// into the map and put the session where it says it was.
///
/// The machine that loads it is a fresh one whose boot ran the same way, so its
/// own buffer and table allocations are the addresses the image's bytes expect.
/// `restore` at the prompt starts the session over for this reason.
///
/// @param length how many bytes the host staged
/// @returns zero, or a negative status
#[no_mangle]
pub extern "C" fn wdos_image_load(length: i32) -> i32 {
    if length < 0 {
        return -7;
    }
    match check_image(length as u32) {
        Ok(header) => load_image(&header),
        Err(status) => status,
    }
}

/// The open flags a file write needs, as `src/fs/status.js` reads them.
const OPEN_WRITE: i32 = 2;
const OPEN_CREATE: i32 = 4;
const OPEN_TRUNCATE: i32 = 8;

/// The syscall number of the file write: `write_file`, ABI 11.
const SYSCALL_WRITE_FILE: i32 = 11;

/// How many bytes of the staging area one `read` of an image asks for.
const IMAGE_READ_ROOM: u32 = 4096;

/// Add one byte to a message, without running past its end.
///
/// @param message the buffer to write into
/// @param at how far it has got
/// @param byte the byte to add
fn push(message: &mut [u8], at: &mut usize, byte: u8) {
    if *at < message.len() {
        message[*at] = byte;
        *at += 1;
    }
}

/// Digits of a number, for a message a person reads.
///
/// @param at where in `message` to write them
/// @param value the number
/// @param message the buffer to write into
/// @returns where they end
fn decimal_at(at: usize, value: u32, message: &mut [u8]) -> usize {
    let mut digits = [0u8; 10];
    let mut count = 0usize;
    let mut left = value;
    loop {
        digits[count] = b'0' + (left % 10) as u8;
        count += 1;
        left /= 10;
        if left == 0 || count == digits.len() {
            break;
        }
    }

    let mut out = at;
    while count > 0 {
        count -= 1;
        if out < message.len() {
            message[out] = digits[count];
            out += 1;
        }
    }
    out
}

/// Say what an image was saved without: how many scripts, then the path of each,
/// so a person knows what to load again.
///
/// @param header what `check_image` read
fn say_missing(header: &ImageHeader) {
    if header.dropped == 0 {
        return;
    }

    let mut message = [0u8; 64];
    let mut at = 0usize;
    for byte in *b"image was saved without " {
        push(&mut message, &mut at, byte);
    }
    at = decimal_at(at, header.dropped, &mut message);
    if header.dropped == 1 {
        for byte in *b" script\n" {
            push(&mut message, &mut at, byte);
        }
    } else {
        for byte in *b" scripts\n" {
            push(&mut message, &mut at, byte);
        }
    }
    write_cells(&message[..at]);

    let block = IMAGE_STAGE + IMAGE_HEADER + header.dir_len + (header.scripts - crate::memory::HEAP_BASE);
    let named = core::cmp::min(read_word(block + 8), SCRIPT_LOST);
    let mut index = 0u32;
    while index < named {
        let entry = block + SCRIPT_LOST_AT + index * PATH_CAPACITY;
        index += 1;

        let mut line = [0u8; 96];
        let mut at = 0usize;
        for byte in *b"load again: " {
            push(&mut line, &mut at, byte);
        }
        let mut byte = 0u32;
        while byte + 1 < PATH_CAPACITY {
            let next = read_byte(entry + byte);
            if next == 0 {
                break;
            }
            push(&mut line, &mut at, next);
            byte += 1;
        }
        push(&mut line, &mut at, b'\n');
        write_cells(&line[..at]);
    }

    if header.dropped > named {
        let mut line = [0u8; 64];
        let mut at = 0usize;
        for byte in *b"and " {
            push(&mut line, &mut at, byte);
        }
        at = decimal_at(at, header.dropped - named, &mut line);
        for byte in *b" more, not named\n" {
            push(&mut line, &mut at, byte);
        }
        write_cells(&line[..at]);
    }
}

/// Say how many of the session's files an image was saved without: the section
/// carries the count, so the person who restores it learns what is missing.
///
/// @param header what `check_image` read
fn say_missing_files(header: &ImageHeader) {
    if header.dropped_files == 0 {
        return;
    }

    let mut message = [0u8; 64];
    let mut at = 0usize;
    for byte in *b"image was saved without " {
        push(&mut message, &mut at, byte);
    }
    at = decimal_at(at, header.dropped_files, &mut message);
    if header.dropped_files == 1 {
        for byte in *b" file\n" {
            push(&mut message, &mut at, byte);
        }
    } else {
        for byte in *b" files\n" {
            push(&mut message, &mut at, byte);
        }
    }
    write_cells(&message[..at]);
}

/// Say how many of an image's scripts the tree would not take.
///
/// @param count how many could not be written
fn say_stuck(count: u32) {
    let mut message = [0u8; 64];
    let mut at = 0usize;
    for byte in *b"could not write scripts: " {
        push(&mut message, &mut at, byte);
    }
    at = decimal_at(at, count, &mut message);
    push(&mut message, &mut at, b'\n');
    write_cells(&message[..at]);
}

/// Say one line at the prompt about an image: `saved /home/s.img: 1312 bytes`,
/// or `error: cannot save /home/s.img: -5`.
///
/// @param verb what it leads with
/// @param path the path it is about, already copied: a restore starts the session
///   over, and that reads the input buffer again
/// @param number bytes carried, or the status that stopped it
fn say_image(verb: &[u8], path: &[u8], number: i32) {
    let mut message = [0u8; 192];
    let mut at = 0usize;

    let mut index = 0usize;
    while index < verb.len() {
        push(&mut message, &mut at, verb[index]);
        index += 1;
    }
    push(&mut message, &mut at, b' ');

    let mut index = 0usize;
    while index < path.len() {
        push(&mut message, &mut at, path[index]);
        index += 1;
    }

    push(&mut message, &mut at, b':');
    push(&mut message, &mut at, b' ');
    if number < 0 {
        push(&mut message, &mut at, b'-');
    }
    let digits = if number < 0 {
        number.unsigned_abs()
    } else {
        number as u32
    };
    at = decimal_at(at, digits, &mut message);
    if number >= 0 {
        for byte in *b" bytes" {
            push(&mut message, &mut at, byte);
        }
    }
    push(&mut message, &mut at, b'\n');

    write_cells(&message[..at]);
}

/// Copy a path the prompt holds out of the input buffer, with the terminator a
/// syscall needs.
///
/// The copy is the point: a restore starts the session over, and the boot scripts
/// then read their own text into the input buffer.
///
/// @param at where the path starts in the input buffer
/// @param length how many bytes it is
/// @param path where to put it, with room for the terminator
/// @returns how many bytes it took, or `None` when it does not fit
fn stage_prompt_path(at: u32, length: u32, path: &mut [u8]) -> Option<u32> {
    if length as usize + 1 >= path.len() {
        return None;
    }
    let mut index = 0usize;
    while index < length as usize {
        path[index] = read_byte(at + index as u32);
        index += 1;
    }
    path[index] = 0;
    Some(length)
}

/// Where a script and the module compiled from it are staged: above the heap's
/// limit, beside an image's staging area, so the heap can never reach them.
///
/// A module is 16 KiB at the most, and the script 8 KiB: a file a word reads is
/// kept in the line log while it waits, and the log holds 32 KiB of bytes, so the
/// two together still fit with room for a line's other calls.
const MODULE_STAGE: u32 = IMAGE_STAGE;
const MODULE_LIMIT: u32 = 16 * 1024;
const SCRIPT_STAGE: u32 = MODULE_STAGE + MODULE_LIMIT;
const SCRIPT_LIMIT: u32 = 8 * 1024;

/// Where two paths on a prompt line are, separated by spaces.
///
/// @param at where the line's arguments start
/// @param length how long they are
/// @returns the first path and the second, or `None` when there are not two
fn split_paths(at: u32, length: u32) -> Option<(u32, u32, u32, u32)> {
    let end = at + length;
    let mut first = at;
    while first < end && read_byte(first) == b' ' {
        first += 1;
    }
    let mut gap = first;
    while gap < end && read_byte(gap) != b' ' {
        gap += 1;
    }
    if gap == first || gap == end {
        return None;
    }
    let mut second = gap;
    while second < end && read_byte(second) == b' ' {
        second += 1;
    }
    let mut last = end;
    while last > second && read_byte(last - 1) == b' ' {
        last -= 1;
    }
    if second == last {
        return None;
    }
    Some((first, gap - first, second, last - second))
}

/// Read a whole file into the staging area above the heap.
///
/// Every call goes through `file`, so a mount that has not answered yet leaves the
/// word a line the prompt runs again: the log restores the calls it already made,
/// with the bytes they produced at the addresses they produced them at, and asks
/// again only the call that is out.
///
/// @param path the file, NUL-terminated
/// @param at where its bytes go
/// @param capacity the most it may be
/// @returns how many bytes it was, `PENDING` for a mount that has not answered,
///   or the status that stopped it
fn read_staged(path: &[u8], at: u32, capacity: u32) -> Result<u32, i32> {
    let fd = file(SYSCALL_OPEN, path.as_ptr() as i32, OPEN_READ, 0, 0);
    if fd == PENDING {
        return Err(PENDING);
    }
    if fd < 0 {
        return Err(fd);
    }
    if !grow_to(at + capacity) {
        file(SYSCALL_CLOSE, fd, 0, 0, 0);
        return Err(-5);
    }

    let mut total = 0u32;
    while total < capacity {
        let room = core::cmp::min(4096, capacity - total);
        let count = file(SYSCALL_READ, fd, (at + total) as i32, room as i32, 0);
        if count == PENDING {
            return Err(PENDING);
        }
        if count < 0 {
            file(SYSCALL_CLOSE, fd, 0, 0, 0);
            return Err(count);
        }
        if count == 0 {
            break;
        }
        total += count as u32;
    }

    // One more byte tells a file that exactly filled the room from one that did
    // not fit, so a script is never compiled from a cut.
    if total >= capacity {
        let extra = file(SYSCALL_READ, fd, at as i32, 1, 0);
        if extra == PENDING {
            return Err(PENDING);
        }
        file(SYSCALL_CLOSE, fd, 0, 0, 0);
        if extra > 0 {
            return Err(-5);
        }
        return Ok(total);
    }

    file(SYSCALL_CLOSE, fd, 0, 0, 0);
    Ok(total)
}

/// `compile <script> <module>`: compile a script to a `wasm32` module, and write
/// the module to a file.
///
/// The compiler is the host's own, reached by number: the kernel stages the
/// script's text and the host writes the module back into the same staging area,
/// so a machine compiles a program without a toolchain.
///
/// @param at where the two paths start in the input buffer
/// @param length how long they are
/// @returns zero once it has said what happened, or `ERR_WAIT` when a call to a
///   mount that answers late has not settled: the prompt runs the line again
fn compile_script(at: u32, length: u32) -> i32 {
    let Some((from, from_len, to, to_len)) = split_paths(at, length) else {
        write_cells(b"error: compile needs a script and a module path\n");
        return 0;
    };
    let mut source = [0u8; PATH_CAPACITY as usize];
    let Some(source_len) = stage_prompt_path(from, from_len, &mut source) else {
        write_cells(b"error: path too long\n");
        return 0;
    };
    let mut module = [0u8; PATH_CAPACITY as usize];
    let Some(module_len) = stage_prompt_path(to, to_len, &mut module) else {
        write_cells(b"error: path too long\n");
        return 0;
    };
    let shown = &source[..source_len as usize];
    let named = &module[..module_len as usize];

    let text = match read_staged(shown, SCRIPT_STAGE, SCRIPT_LIMIT) {
        Ok(text) => text,
        Err(PENDING) => return crate::eval::ERR_WAIT,
        Err(status) => {
            say_image(b"error: cannot compile", shown, status);
            return 0;
        }
    };

    let written = ask4(
        SYSCALL_COMPILE,
        SCRIPT_STAGE as i32,
        text as i32,
        MODULE_STAGE as i32,
        MODULE_LIMIT as i32,
    );
    if written < 0 {
        say_image(b"error: cannot compile", shown, written);
        return 0;
    }

    let fd = file(
        SYSCALL_OPEN,
        module.as_ptr() as i32,
        OPEN_WRITE | OPEN_CREATE | OPEN_TRUNCATE,
        0,
        0,
    );
    if fd == PENDING {
        return crate::eval::ERR_WAIT;
    }
    if fd < 0 {
        say_image(b"error: cannot compile", shown, fd);
        return 0;
    }
    let wrote = file(SYSCALL_WRITE_FILE, fd, MODULE_STAGE as i32, written, 0);
    if wrote == PENDING {
        return crate::eval::ERR_WAIT;
    }
    file(SYSCALL_CLOSE, fd, 0, 0, 0);
    if wrote < 0 {
        say_image(b"error: cannot compile", shown, wrote);
        return 0;
    }
    say_image(b"compiled", named, written);
    0
}

/// `run <module>`: hand a compiled module to the host, which instantiates it
/// against this same machine and prints what it answers.
///
/// Nothing is printed here when it works: the value is the host's, printed as
/// `display` would print it, and the prompt follows it.
///
/// @param at where the path starts in the input buffer
/// @param length how long it is
/// @returns zero once it has said what happened, or `ERR_WAIT` when the module's
///   mount has not answered: the prompt runs the line again
fn run_module_line(at: u32, length: u32) -> i32 {
    let mut path = [0u8; PATH_CAPACITY as usize];
    let Some(path_len) = stage_prompt_path(at, length, &mut path) else {
        write_cells(b"error: path too long\n");
        return 0;
    };
    let shown = &path[..path_len as usize];

    let size = match read_staged(shown, MODULE_STAGE, MODULE_LIMIT) {
        Ok(size) => size,
        Err(PENDING) => return crate::eval::ERR_WAIT,
        Err(status) => {
            say_image(b"error: cannot run", shown, status);
            return 0;
        }
    };
    if size == 0 {
        say_image(b"error: cannot run", shown, -7);
        return 0;
    }

    let status = ask4(SYSCALL_RUN_MODULE, MODULE_STAGE as i32, size as i32, 0, 0);
    if status < 0 {
        say_image(b"error: cannot run", shown, status);
    }
    0
}

/// `save <path>`: write the session's image to a file, and say what happened.
///
/// The image is taken before the file is touched, and taking it again on a retry
/// writes the same bytes at the same place: the session has not changed while the
/// mount was answering. The write itself is one call, so no bytes go to the log's
/// arena and an image of any size can wait.
///
/// @param at where the path starts in the input buffer
/// @param length how long it is
/// @returns zero once it has said what happened, or `ERR_WAIT` when the mount has
///   not answered: the prompt runs the line again
fn save_image(at: u32, length: u32) -> i32 {
    let mut path = [0u8; PATH_CAPACITY as usize];
    let Some(path_len) = stage_prompt_path(at, length, &mut path) else {
        write_cells(b"error: path too long\n");
        return 0;
    };
    let shown = &path[..path_len as usize];

    let need = wdos_image_need();
    if need < 0 {
        say_image(b"error: cannot save", shown, need);
        return 0;
    }
    let written = wdos_image();
    if written < 0 {
        say_image(b"error: cannot save", shown, written);
        return 0;
    }

    // The files this session wrote go into the image after its heap, so a restored
    // session finds its data again. The host reads them, which is why this call can
    // answer `-1` and the word can wait.
    let stage = IMAGE_STAGE + written as u32;
    if !grow_to(stage + IMAGE_FILES_ROOM) {
        say_image(b"error: cannot save", shown, -5);
        return 0;
    }
    let files = file(
        SYSCALL_IMAGE_FILES,
        stage as i32,
        IMAGE_FILES_ROOM as i32,
        path.as_ptr() as i32,
        0,
    );
    if files == PENDING {
        return crate::eval::ERR_WAIT;
    }
    if files < 0 {
        say_image(b"error: cannot save", shown, files);
        return 0;
    }
    let total = written + files;
    // The section's first word says how many of the session's files it had no room
    // for, so the line that says the image was written can say so as well.
    let left_out = if files > 0 { read_word(stage) } else { 0 };

    let fd = file(
        SYSCALL_OPEN,
        path.as_ptr() as i32,
        OPEN_WRITE | OPEN_CREATE | OPEN_TRUNCATE,
        0,
        0,
    );
    if fd == PENDING {
        return crate::eval::ERR_WAIT;
    }
    if fd < 0 {
        say_image(b"error: cannot save", shown, fd);
        return 0;
    }
    let wrote = file(SYSCALL_WRITE_FILE, fd, IMAGE_STAGE as i32, total, 0);
    if wrote == PENDING {
        return crate::eval::ERR_WAIT;
    }
    file(SYSCALL_CLOSE, fd, 0, 0, 0);
    if wrote < 0 {
        say_image(b"error: cannot save", shown, wrote);
        return 0;
    }
    say_saved(shown, total, state().dropped, left_out);
    0
}

/// Say an image was written, and how many scripts and files it could not carry.
///
/// @param path where the image went
/// @param written how many bytes the whole image is, the file section included,
///   so the line gives the same number a restore of it prints
/// @param dropped how many scripts the record refused
/// @param left_out how many files the section had no room for
fn say_saved(path: &[u8], written: i32, dropped: u32, left_out: u32) {
    let mut message = [0u8; 192];
    let mut at = 0usize;
    for byte in *b"saved " {
        push(&mut message, &mut at, byte);
    }
    for byte in path {
        push(&mut message, &mut at, *byte);
    }
    push(&mut message, &mut at, b':');
    push(&mut message, &mut at, b' ');
    at = decimal_at(at, written.unsigned_abs(), &mut message);
    for byte in *b" bytes" {
        push(&mut message, &mut at, byte);
    }
    if dropped > 0 {
        for byte in *b" (" {
            push(&mut message, &mut at, byte);
        }
        at = decimal_at(at, dropped, &mut message);
        if dropped == 1 {
            for byte in *b" script not carried" {
                push(&mut message, &mut at, byte);
            }
        } else {
            for byte in *b" scripts not carried" {
                push(&mut message, &mut at, byte);
            }
        }
        push(&mut message, &mut at, b')');
    }
    if left_out > 0 {
        for byte in *b" (" {
            push(&mut message, &mut at, byte);
        }
        at = decimal_at(at, left_out, &mut message);
        if left_out == 1 {
            for byte in *b" file not carried" {
                push(&mut message, &mut at, byte);
            }
        } else {
            for byte in *b" files not carried" {
                push(&mut message, &mut at, byte);
            }
        }
        push(&mut message, &mut at, b')');
    }
    push(&mut message, &mut at, b'\n');
    write_cells(&message[..at]);
}

/// The path a `restore` that is waiting to read its image was given.
///
/// The word's own stack is gone by the time a read has answered, and the line that
/// says how it went still needs the name, so the last path it staged is kept here.
static mut RESUME_PATH: [u8; PATH_CAPACITY as usize] = [0u8; PATH_CAPACITY as usize];

/// How many bytes of {@link RESUME_PATH} are the path.
static mut RESUME_PATH_LEN: u32 = 0;

/// `restore <path>`: read a session's image back from a file and carry on from
/// where it left off.
///
/// The `open` goes through `file`, so a mount that has not answered yet leaves the
/// word a line the prompt runs again with the open already made. The reads do not:
/// an image is tens of KiB, more than the log's arena carries, so the handle and
/// the place it has read to go in the state and the prompt carries the copy on from
/// there, the way the shell's `cat` does. The image is landed only after the last
/// read has answered, so an attempt that stopped short has changed nothing.
///
/// @param at where the path starts in the input buffer
/// @param length how long it is
/// @returns zero once it has said what happened, or `ERR_WAIT` when the mount has
///   not answered: the prompt carries the copy on
fn restore_image(at: u32, length: u32) -> i32 {
    let mut path = [0u8; PATH_CAPACITY as usize];
    let Some(path_len) = stage_prompt_path(at, length, &mut path) else {
        write_cells(b"error: path too long\n");
        return 0;
    };
    let shown = &path[..path_len as usize];

    let fd = file(SYSCALL_OPEN, path.as_ptr() as i32, OPEN_READ, 0, 0);
    if fd == PENDING {
        return crate::eval::ERR_WAIT;
    }
    if fd < 0 {
        say_image(b"error: cannot restore", shown, fd);
        return 0;
    }

    // The reads are not the log's, so the log stops here: what follows is carried
    // on from the state if it has to wait.
    crate::line_begin();
    unsafe {
        let slot = core::ptr::addr_of_mut!(RESUME_PATH);
        let mut index = 0u32;
        while index < path_len {
            (*slot)[index as usize] = path[index as usize];
            index += 1;
        }
        *core::ptr::addr_of_mut!(RESUME_PATH_LEN) = path_len;
    }
    state().handle = fd;
    state().resume_at = 0;
    state().resume = RESUME_IMAGE;
    copy_image(shown)
}

/// Read the rest of an image into the staging area, a chunk at a time, and land it
/// once the last read has answered.
///
/// Each call moves the handle's offset and the place in the state, so a read that
/// is still out costs nothing: the copy stops, and the retry asks for the bytes
/// that come next. Nothing of the image is used until it is whole.
///
/// @param shown the path the image was named at, for what is printed
/// @returns zero once the image is landed or refused, or `ERR_WAIT` when a call is
///   still out
fn copy_image(shown: &[u8]) -> i32 {
    let fd = state().handle;
    // The most an image can take: the header, the directory and the largest heap
    // it could carry.
    let limit = IMAGE_HEADER + crate::eval::IMAGE_DIR_CAPACITY as u32 + crate::memory::HEAP_LIMIT;

    loop {
        let total = state().resume_at;
        if total >= limit {
            break;
        }
        let room = core::cmp::min(IMAGE_READ_ROOM, limit - total);
        if !grow_to(IMAGE_STAGE + total + room) {
            shell_file(SYSCALL_CLOSE, fd, 0, 0, 0);
            clear_resume();
            say_image(b"error: cannot restore", shown, -5);
            return 0;
        }
        let count = shell_file(SYSCALL_READ, fd, (IMAGE_STAGE + total) as i32, room as i32, 0);
        if waiting() {
            return crate::eval::ERR_WAIT;
        }
        if count <= 0 {
            break;
        }
        state().resume_at = total + count as u32;
    }

    shell_file(SYSCALL_CLOSE, fd, 0, 0, 0);
    if waiting() {
        return crate::eval::ERR_WAIT;
    }

    // The image is landed once everything it carries is in the tree: a landing that
    // has to wait for the host comes back here with the handle still known, so the
    // attempt that finishes writes the files once and starts the session over once.
    let status = land_image(state().resume_at, shown);
    if status == crate::eval::ERR_WAIT {
        return status;
    }
    clear_resume();
    if status != 0 {
        say_image(b"error: cannot restore", shown, status);
    }
    0
}

/// Carry on a `restore` a wait stopped, from the handle, the place and the path
/// the state kept.
///
/// @returns zero once the image is landed or refused, or `ERR_WAIT` when a call is
///   still out
fn resume_image() -> i32 {
    let path = unsafe { *core::ptr::addr_of!(RESUME_PATH) };
    let length = unsafe { *core::ptr::addr_of!(RESUME_PATH_LEN) } as usize;
    copy_image(&path[..length])
}

/// Put a staged image into the session: check it, write its scripts back, start
/// the session over, then load it.
///
/// The prompt's `restore <path>` and the page's control both come through here, so
/// an image means the same thing from either of them.
///
/// @param total how many bytes the caller staged at `IMAGE_STAGE`
/// @param name what the line that says it worked calls the image
/// @returns zero, or a negative status
fn land_image(total: u32, name: &[u8]) -> i32 {
    // The image is checked before the session is touched, so a file that is not an
    // image costs a line and nothing else.
    let header = match check_image(total) {
        Ok(header) => header,
        Err(status) => return status,
    };

    // The scripts the image carries go back into the tree first, so the boot that
    // starting over runs finds them: a machine whose tree had none boots the
    // image's own scripts, and one that still has them gets the same bytes.
    let stuck = write_scripts(&header);

    // The files the session wrote go back the same way, and for the same reason:
    // what a restored session finds on disk is what the saved one left there. The
    // host writes them, so this can wait, and the word runs again if it does.
    if header.files > 0 {
        let at = IMAGE_STAGE
            + IMAGE_HEADER
            + header.dir_len
            + (header.mark - crate::memory::HEAP_BASE);
        let applied = file(SYSCALL_IMAGE_APPLY, at as i32, header.files as i32, 0, 0);
        if applied == PENDING {
            return crate::eval::ERR_WAIT;
        }
        if applied < 0 {
            return applied;
        }
    }

    // An image expects the heap a boot leaves, so the session starts over for it:
    // whatever this prompt had made since is gone, which is the price of the
    // image's addresses landing where they point.
    if !begin_session() {
        return -5;
    }
    write_cells(SESSION_RESTART);

    let status = load_image(&header);
    if status != 0 {
        return status;
    }
    if stuck > 0 {
        say_stuck(stuck);
    }
    say_image(b"restored", name, total as i32);
    // An image that gave up a script at save time carries the count and the names,
    // so the person who restores it learns what is missing instead of finding out
    // later. The files it had no room for are counted in the section, and said the
    // same way.
    say_missing(&header);
    say_missing_files(&header);
    0
}

/// Put an image a host staged at `IMAGE_STAGE` into the session, the same way the
/// prompt's `restore <path>` does: its scripts back into the tree, the session
/// started over, then the image.
///
/// A page's control has no path to name, so its line reads `restored image: N
/// bytes`.
///
/// @param length how many bytes the host staged
/// @returns zero, or a negative status
#[no_mangle]
pub extern "C" fn wdos_image_resume(length: i32) -> i32 {
    if length < 0 {
        return -7;
    }
    land_image(length as u32, b"image")
}

/// @param at where the line starts in the input buffer
/// @param end where it ends
/// @param word what the line must start with
/// @returns where the argument starts and how long it is, when the line starts
///   with that word and has one
fn after_word(at: u32, end: u32, word: &[u8]) -> Option<(u32, u32)> {
    if end <= at + word.len() as u32 {
        return None;
    }
    if !words_at(at, word) {
        return None;
    }

    let mut start = at + word.len() as u32;
    let mut last = end;
    while start < last && read_byte(start) == b' ' {
        start += 1;
    }
    while last > start && read_byte(last - 1) == b' ' {
        last -= 1;
    }
    if start == last {
        return None;
    }
    Some((start, last - start))
}

/// Print the words of the last failure as the prompt reports one: `error: …`.
fn print_failure() {
    let mut message = [0u8; OUTPUT_CAPACITY as usize];
    let mut length = 0usize;
    while length < b"error: ".len() {
        message[length] = b"error: "[length];
        length += 1;
    }

    let at = crate::eval::wdos_failure();
    let count = crate::eval::wdos_failure_length() as usize;
    let mut index = 0usize;
    while index < count && length + 1 < message.len() {
        message[length] = read_byte(at + index as u32);
        length += 1;
        index += 1;
    }
    message[length] = b'\n';
    length += 1;
    write_cells(&message[..length]);
}

/// Blink the prompt's block cursor, for a console that has no line editor to hand
/// the caret to. A machine with a keyboard stops blinking once it starts reading.
fn blink() -> i32 {
    let now = ask(SYSCALL_TIME_MS, 0, 0, 0);
    if now < state().next_at {
        return 0;
    }

    let current = state();
    current.cursor = !current.cursor;
    let (row, column, cursor) = (current.prompt_row, current.prompt_column, current.cursor);
    put(
        column,
        row,
        if cursor { BLOCK } else { 0x20 },
        if cursor { ATTR_CURSOR } else { ATTR_PROMPT },
    );
    state().next_at = now + BLINK_MS;

    present();
    1
}

/// Wait for a line at the prompt: poll `read_line`, echo the line into the frame
/// and put the prompt back. Nothing is painted while the user types, because
/// presenting the plane would erase the caret and the echoed line the console's
/// own editor draws.
fn read_command() -> i32 {
    let current = state();
    // A command whose file call was still out stopped the prompt: no editor is
    // read and nothing is painted, so the retry below is the only thing that runs.
    if current.waiting {
        let length = current.wait_len;
        current.waiting = false;
        line_rewind();
        return finish_command(length);
    }

    let line = current.line;
    let column = current.prompt_column;
    let row = current.prompt_row;
    let printed = current.printed;

    // A prompt drawn in the plane knows its cell; one printed through
    // `write_cells` left the caret right after it, which is where the line starts.
    let origin = if printed {
        CARET_ORIGIN
    } else {
        (column | (row << 16)) as i32
    };
    let count = ask(SYSCALL_READ_LINE, line as i32, LINE_CAPACITY as i32, origin);
    if count == 0 {
        return 0;
    }
    if count == READ_LINE_UNAVAILABLE {
        return blink();
    }

    if count > 0 {
        current.wait_len = count as u32;
        // A fresh line: nothing the last command answered is remembered.
        line_begin();
        return finish_command(count as u32);
    }
    print_prompt();
    1
}

/// Run one typed line of the shell, or keep it for another tick when a file call
/// it made has not answered yet.
///
/// The shell's commands run over the same filesystem the Lisp prompt does, so
/// they meet the same `-1`: `cd` opens and lists a directory, `dir` scans it and
/// `cat` reads a file, and any of those calls can still be out. A command that
/// stopped is carried on from what it already knows: `cd` is three calls, so it
/// runs the line again with its calls answered from the log, while `dir` and `cat`
/// are loops and resume from the handle and the place they left in the state. That
/// is what keeps a long listing or a big file inside the ABI's patience instead of
/// inside the log's bounds.
///
/// @param length how many bytes the typed line occupies
/// @returns one painted tick, or zero when the command is still waiting
fn finish_command(length: u32) -> i32 {
    let took = if state().resume == RESUME_NONE {
        run_line(length)
    } else {
        resume_command();
        false
    };

    let current = state();
    if waiting() {
        current.waiting = true;
        current.wait_len = length;
        return 0;
    }
    if took {
        return 1;
    }
    print_prompt();
    1
}

/// Carry on the command a wait stopped, from the handle and the place the last
/// attempt left in the state.
fn resume_command() {
    match state().resume {
        RESUME_DIR => list_names(),
        RESUME_CAT => copy_file(),
        _ => close_handle(),
    }
}

/// Lay the plane out for a grid. The map is fixed, so this is geometry and the
/// memory the map needs, and nothing else — no screen is painted and no session
/// state is touched. Answers false when the console reports no grid at all.
fn lay_out(packed: i32) -> bool {
    let cols = (packed & 0xffff) as u32;
    let rows = ((packed >> 16) & 0xffff) as u32;
    if cols == 0 || rows == 0 {
        return false;
    }

    grow_to_heap_base();

    let current = state();
    current.cols = cols;
    current.rows = rows;
    current.chars = CHARS;
    current.attrs = ATTRS;
    current.painting = cols * rows <= PLANE_CELLS;
    current.prompt_row = rows - 1;
    current.prompt_column = 4;
    current.packed = packed;
    true
}

/// Boot into the shell: blank the console, lay the plane out, stage the typed
/// line on the heap and paint the banner and the prompt.
fn start(packed: i32) {
    ask(SYSCALL_CLEAR, 0, 0, 0);
    if !lay_out(packed) {
        return;
    }

    reset_heap();
    let Some(line) = heap_alloc(LINE_CAPACITY) else {
        return;
    };

    let current = state();
    current.line = line;
    current.path[0] = b'/';
    current.path_len = 1;
    current.step = 0;
    current.mode = MODE_PROMPT;
    current.cursor = true;
    current.booted = true;
    current.next_at = 0;
    current.waiting = false;
    current.wait_len = 0;

    shell();
}

/// Blank the plane the shell paints.
fn clear_plane() {
    let rows = state().rows;
    let mut row = 0;
    while row < rows {
        fill_row(row, 0x20, ATTR_TEXT);
        row += 1;
    }
}

/// Paint the shell's own screen: the banner and the prompt, with nothing
/// rehearsed above them.
fn shell() {
    clear_resume();
    clear_plane();

    fill_row(0, 0x20, ATTR_BANNER);
    let column = text_at(0, 0, b"wdos shell 0.1.0 (abi ", ATTR_BANNER);
    let column = number_at(column, 0, ABI_VERSION as u32, ATTR_BANNER);
    text_at(column, 0, b")", ATTR_BANNER);

    draw_prompt();
    present();
}

/// Paint one step of the demo, whichever it is.
fn paint_step(step: u32) {
    match step {
        0 => step_banner(),
        1 => step_glyphs(),
        2 => step_frame(),
        3 => step_scroll(),
        _ => step_prompt(),
    }
}

/// A grid change is not a reboot: re-lay the plane and put back what was on it,
/// keeping the path, the typed line and a running demo exactly where they were.
fn relay() {
    match state().mode {
        MODE_SANITY => {
            clear_plane();
            let done = state().step;
            let mut step = 0;
            while step < done {
                paint_step(step);
                step += 1;
            }
            present();
        }
        // The prompt keeps its screen across a grid change, as the JavaScript
        // reference did: the console keeps the scrollback, the session keeps its
        // definitions, and the prompt is written again on the row the editor was
        // on — from column 0, because the prompt that was there is still there.
        // A line that is waiting writes nothing: its prompt has not come back yet.
        MODE_LISP => {
            if !state().waiting {
                // A form that is still being read keeps the prompt it had: the
                // grid moved the caret, not the prompt, and the next answer from
                // the console is the one the grid ended, not a person's line.
                if state().source_len > 0 {
                    state().relaid = true;
                    write_cells(b"\r.. ");
                } else {
                    write_cells(b"\r> ");
                }
            }
        }
        _ => shell(),
    }
}

/// `SANITY`: take the screen and start the five-step demo, which paints one step
/// per tick and leaves the prompt it drew for the shell to carry on from.
fn start_demo() {
    let now = ask(SYSCALL_TIME_MS, 0, 0, 0);
    clear_plane();
    present();

    let current = state();
    current.mode = MODE_SANITY;
    current.step = 0;
    current.next_at = now + STEP_MS;
}

/// One step of the demo, once its deadline has passed. A finished run needs no
/// clock, so the shell takes over on the next tick rather than on the next
/// deadline.
fn run_sanity() -> i32 {
    let step = state().step;
    if step >= STEP_COUNT {
        state().mode = MODE_PROMPT;
        return 1;
    }

    let now = ask(SYSCALL_TIME_MS, 0, 0, 0);
    if now < state().next_at {
        return 0;
    }

    paint_step(step);
    let current = state();
    current.step = step + 1;
    current.next_at = now + STEP_MS;
    present();
    1
}

/// The ABI this kernel was built against; the loader refuses a newer one.
#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    ABI_VERSION
}

/// Boot straight into the Lisp prompt: the shell's screen, then the prompt, its
/// session and its boot scripts. This is what the page boots.
#[no_mangle]
pub extern "C" fn boot_lisp() {
    let packed = ask(SYSCALL_CONSOLE_SIZE, 0, 0, 0);
    start(packed);
    start_lisp();
}

/// Boot: check the map and open the shell's prompt. The five-step run is the
/// `sanity` command now, so a boot no longer rehearses it.
#[no_mangle]
pub extern "C" fn boot() {
    // The planes sit at fixed addresses, so an image that grew into the map would
    // be overwritten by the first paint. That is a build that broke the layout,
    // and refusing to run is the whole answer to it.
    if linked_end() > MAP_BASE {
        core::arch::wasm32::unreachable();
    }
    let packed = ask(SYSCALL_CONSOLE_SIZE, 0, 0, 0);
    start(packed);
}

/// One unit of machine time. A grid change re-lays the plane and carries on; a
/// running demo paints its next step; otherwise the prompt reads a line.
#[no_mangle]
pub extern "C" fn tick() -> i32 {
    let packed = ask(SYSCALL_CONSOLE_SIZE, 0, 0, 0);

    let (booted, current_packed, mode) = {
        let current = state();
        (current.booted, current.packed, current.mode)
    };
    if !booted {
        start(packed);
        return 1;
    }
    if packed != current_packed {
        if lay_out(packed) {
            relay();
        }
        return 1;
    }

    if mode == MODE_SANITY {
        return run_sanity();
    }
    if mode == MODE_LISP {
        return lisp_tick();
    }
    read_command()
}
