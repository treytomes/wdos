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
/// Version 5 added the filesystem calls. This kernel imports `syscall` with
/// four arguments so it can make all six of them; nothing here calls one yet —
/// `cd`, `dir` and the file commands land in the next step.
const ABI_VERSION: i32 = 5;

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

/// `open`'s read flag, from `src/fs/status.js`.
const OPEN_READ: i32 = 1;

/// What `read_line` answers besides a line and its length.
const READ_LINE_UNAVAILABLE: i32 = -1;

/// The origin that means "wherever the console's caret already is" (`CARET_ORIGIN`).
const CARET_ORIGIN: i32 = -1;

/// Bytes reserved for the typed line, after the planes.
const LINE_CAPACITY: u32 = 256;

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
    ask(SYSCALL_WRITE_CELLS, cells.as_ptr() as i32, cells.len() as i32, 0);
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

/// `CD`: with no argument print the current directory; otherwise resolve the
/// path against the current one and move the prompt into what the filesystem
/// answers. Components keep their case, because the VFS is case-sensitive:
/// `/home/trey` is not `/HOME/TREY`.
fn change_directory(args: &[u8]) {
    if args.is_empty() {
        print_path();
        return;
    }

    let mut buffer = [0u8; PATH_CAPACITY as usize];
    let mut length = 1;
    buffer[0] = b'/';
    if args[0] != b'/' {
        length = copy_path(&mut buffer, 0);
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
            print_errno(b"cannot cd", -7);
            return;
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

    let status = probe_directory(&buffer, length);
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
    let mut index = 0;
    while index < length && index < staged.len() - 1 {
        staged[index] = path[index];
        index += 1;
    }
    staged[index] = 0;

    let fd = ask(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0);
    if fd < 0 {
        return fd;
    }

    let mut one = [0u8; 1];
    let scanned = ask4(SYSCALL_SCAN, fd, 0, one.as_mut_ptr() as i32, 1);
    ask(SYSCALL_CLOSE, fd, 0, 0);
    if scanned < 0 { scanned } else { 0 }
}

/// `DIR`: list the names `scan` hands back for the directory the prompt is in,
/// one per line, in the provider's order. `.` and `..` belong to the filesystem,
/// not to a listing, so they are skipped; an empty directory prints nothing at
/// all and is not an error.
fn list_directory() {
    let (path_len, path) = {
        let current = state();
        (current.path_len as usize, current.path)
    };
    let mut staged = [0u8; PATH_CAPACITY as usize + 1];
    let mut index = 0;
    while index < path_len && index < staged.len() - 1 {
        staged[index] = path[index];
        index += 1;
    }
    staged[index] = 0;

    let fd = ask(SYSCALL_OPEN, staged.as_ptr() as i32, OPEN_READ, 0);
    if fd < 0 {
        print_errno(b"cannot dir", fd);
        return;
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
        buffer[count] = b'\n';
        write_cells(&buffer[..count + 1]);
        entry += 1;
    }
    ask(SYSCALL_CLOSE, fd, 0, 0);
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
    let line = state().line;
    let count = ask(SYSCALL_READ_LINE, line as i32, LINE_CAPACITY as i32, CARET_ORIGIN);
    if count == 0 || count == READ_LINE_UNAVAILABLE {
        // Still typing, or a console with no line editor: paint nothing, or the
        // editor's echoed line would be erased by the repaint.
        return 0;
    }
    if count > 0 {
        eval_line(count as u32);
        write_cells(LISP_PROMPT);
        return 1;
    }

    // Escape, or Enter on nothing: the prompt already on screen is the one we
    // want, so it is rewritten from column 0 rather than appended.
    write_cells(b"\r> ");
    1
}

/// Evaluate one typed line in the session and print the lines it produced.
///
/// Two words answer before the session sees the line, and neither is one the
/// prototype's machine knows: `exit` hands the console back to the shell, and
/// `reset` starts the session over, which is the only way back from a session
/// whose tables are full short of reloading the page. A Lisp program never reads
/// either as a symbol, because the prompt answers first.
///
/// @param length how many bytes the typed line occupies
fn eval_line(length: u32) {
    let start = state().line;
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
    if last - first == 4 && words_at(crate::wdos_in() + first, b"exit") {
        shell();
        let current = state();
        current.mode = MODE_PROMPT;
        current.printed = false;
        return;
    }
    if last - first == 5 && words_at(crate::wdos_in() + first, b"reset") {
        reset_session();
        return;
    }

    print_outcome(crate::eval::wdos_repl(size));
}

/// What the prompt says when its session has been started over.
const SESSION_RESET: &[u8] = b"session reset\n";

/// Start the prompt's session over: the heap and the tables that index it go
/// back to what they were before boot, the filesystem bindings and the boot
/// scripts are made again, and the editor gets a fresh line buffer. It is the
/// reset `wdos_session_reset` is the host's face of, reached from the prompt as
/// `reset` — before it, a session that filled its tables answered definitions
/// again only after a reload.
///
/// The console keeps every row it has printed; only what the session knew goes.
fn reset_session() {
    reset_heap();
    if crate::eval::wdos_install_files() < 0 {
        print_failure();
    }
    boot_scripts();

    let Some(line) = heap_alloc(LINE_CAPACITY) else {
        return;
    };
    state().line = line;
    write_cells(SESSION_RESET);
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

    if count > 0 && run_line(count as u32) {
        return 1;
    }
    print_prompt();
    1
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
        MODE_LISP => write_cells(b"\r> "),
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
