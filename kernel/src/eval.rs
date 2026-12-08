//! The evaluator, in `no_std`: the second slice of Track C3.
//!
//! `src/lisp/evaluator.js` is the prototype; this is the same language, written
//! the way the kernel has to be written. It evaluates forms the reader in
//! `reader.rs` produced, in a root frame holding the primitives, and prints each
//! form's value in the representation `repr()` produces. A pace hands the same
//! program to both and compares the printed values.
//!
//! What it evaluates: `quote`, `if`, `define` (both forms), `set!`, `lambda`,
//! `let`, `let*`, `begin`, `and`, `or`, `when`, `unless`, `cond`, and a core of
//! primitives — arithmetic, comparison, lists, and the predicates. A number is an
//! integer or a real: integers stay exact, one real in a fold makes the fold
//! real, and `/` is true division, so `(/ 7 2)` is `3.5` and `(/ 4 2)` is `2`,
//! which is what the prototype's one number type prints for both.
//!
//! Templates fill in: `quasiquote` walks a template, evaluating the `unquote`d
//! parts and splicing the `unquote-splicing`d ones, one level out for each
//! nested `quasiquote`. Strings are bytes and their primitives are byte
//! oriented — `string-length`, `string-ref` and `substring` count bytes, which is
//! what the prototype's code points are for ASCII — and a string one call builds
//! fits in `STRING_CAPACITY` bytes.
//!
//! Loops and recovery: a named `let` is a procedure called where it is made, `do`
//! repeats test, body and step until the test holds, and `guard` binds an error
//! object and tries its clauses when its body fails. A failure walks out of the
//! evaluator as a code, but writes its words into the module's failure buffer
//! first, so the object a `guard` binds carries the text the prototype reports.
//!
//! `display` and `write` append a line to the program's own output buffer, which a
//! host reads separately from the printed values, and `newline` appends the empty
//! line they leave between.
//!
//! What it does not evaluate yet: macros and the output primitives (`display`,
//! `write`, `newline`), which need a console. A fold that leaves the finite reals
//! (`1e308 * 10`) is an error, not an infinity nobody can print. What is not here
//! answers an error instead of guessing.
//!
//! There are no panics here either: every bound is checked, recursion is capped
//! by a depth limit, runaway evaluation by a step limit, arithmetic overflow and
//! division by zero are errors, and a frame's bindings live in flat tables the
//! same way the reader's values do.
//!
//! A procedure is a slot with tag `PROCEDURE` and four fields doing double duty:
//! `head` is its parameter list, `tail` its body, `start` its environment frame
//! and `length` its name (a symbol). That is the one place this module borrows
//! the reader's slot fields for its own meaning, so the printer that lives there
//! stays unaware of procedures.

use core::ptr::addr_of_mut;

use crate::reader::{
    clear_stdout, decode_point, encode_point, failure_base, failure_text, integer_of, real_of,
    set_failure_length, set_stdout_length, stdout_base, stdout_bytes, stdout_length, Arena, Reader,
    write_input, Slot, Target, Writer, BOOL, CHAR, CONS, EMPTY_SLOT, ERR_FULL, INPUT_CAPACITY,
    INT, NIL, REAL, SYMBOL, TEXT,
};

/// The tag a procedure's slot carries.
const PROCEDURE: u8 = 7;

/// The tag an error object carries: `head` is its message, a string's slot.
const ERROR: u8 = 9;

/// Frames one call may make: the root, and one per closure call and `let`.
const FRAME_CAPACITY: usize = 128;

/// Bindings one call may define across all its frames.
const BINDING_CAPACITY: usize = 1024;

/// Elements one form may have before the evaluator gives up. Every recursive
/// evaluation keeps its operands in fixed arrays, and the kernel's shadow stack
/// is pinned at 64 KiB (see `kernel/.cargo/config.toml`), so this bound is what
/// keeps a deep form from walking off it.
const MAX_FORM: usize = 16;

/// Neighbouring calls may nest this deep; beyond it the form is abandoned.
const MAX_DEPTH: u32 = 24;

/// Steps one call may take, so a runaway form is an error, not a hang.
const STEP_LIMIT: u32 = 200_000;

/// A prologue-less frame: one scope, its bindings a chain, and the scope it
/// extends.
#[derive(Clone, Copy)]
struct Frame {
    /// The enclosing frame, or `NO_FRAME`.
    parent: u32,
    /// The first binding in this frame, or `NO_FRAME` when it has none.
    head: u32,
}

const NO_FRAME: u32 = u32::MAX;

/// One name bound to one value, in a frame's chain of bindings.
#[derive(Clone, Copy)]
struct Binding {
    /// The name, a symbol's slot.
    name: u32,
    value: u32,
    /// The next binding in the same frame, or `NO_FRAME`.
    next: u32,
}

/// Where the frame table and the binding table sit in the heap, by index; they
/// share the allocation `reader.rs` starts, beside the arena.
const FRAME_TABLE: usize = 2;
const BINDING_TABLE: usize = 3;

/// The primitives, by number; the dispatcher and the name table agree on these.
const ADD: i64 = 1;
const SUBTRACT: i64 = 2;
const MULTIPLY: i64 = 3;
const DIVIDE: i64 = 4;
const QUOTIENT: i64 = 5;
const REMAINDER: i64 = 6;
const MODULO: i64 = 7;
const ABS: i64 = 8;
const MINIMUM: i64 = 9;
const MAXIMUM: i64 = 10;
const NUMERIC_EQUAL: i64 = 11;
const LESS: i64 = 12;
const GREATER: i64 = 13;
const LESS_EQUAL: i64 = 14;
const GREATER_EQUAL: i64 = 15;
const ZERO: i64 = 16;
const EVEN: i64 = 17;
const ODD: i64 = 18;
const NOT: i64 = 19;
const CONS_CELL: i64 = 20;
const CAR: i64 = 21;
const CDR: i64 = 22;
const LIST: i64 = 23;
const LENGTH: i64 = 24;
const APPEND: i64 = 25;
const REVERSE: i64 = 26;
const LIST_REF: i64 = 27;
const NULL: i64 = 28;
const PAIR: i64 = 29;
const LIST_P: i64 = 30;
const EQ: i64 = 31;
const EQUAL: i64 = 32;
const NUMBER_P: i64 = 33;
const SYMBOL_P: i64 = 34;
const BOOLEAN_P: i64 = 35;
const STRING_P: i64 = 36;
const CHAR_P: i64 = 37;
const PROCEDURE_P: i64 = 38;
const STRING_APPEND: i64 = 39;
const STRING_LENGTH: i64 = 40;
const SUBSTRING: i64 = 41;
const STRING_UPCASE: i64 = 42;
const STRING_DOWNCASE: i64 = 43;
const STRING_SPLIT: i64 = 44;
const STRING_JOIN: i64 = 45;
const STRING_TO_NUMBER: i64 = 46;
const NUMBER_TO_STRING: i64 = 47;
const STRING_REF: i64 = 48;
const STRING_TO_SYMBOL: i64 = 49;
const SYMBOL_TO_STRING: i64 = 50;
const STRING_FROM_CHARS: i64 = 51;
const ERROR_RAISE: i64 = 52;
const ERROR_MESSAGE: i64 = 53;
const DISPLAY: i64 = 54;
const WRITE: i64 = 55;
const NEWLINE: i64 = 56;

/// The filesystem a machine has, bound by the shell and not by a bare session: a
/// program that wants a disk asks a machine that has one. `write` here is the
/// file call, which is why it replaces the printer's name at the prompt.
const OPEN_FILE: i64 = 57;
const CLOSE_FILE: i64 = 58;
const READ_FILE: i64 = 59;
const WRITE_FILE: i64 = 60;
const SCAN_DIRECTORY: i64 = 61;
const LOAD: i64 = 62;
const CURRENT_OUTPUT: i64 = 63;
const SET_OUTPUT: i64 = 64;
const ERRNO_P: i64 = 65;
const ERRNO_SYMBOL: i64 = 66;

/// The console's own conveniences, which the prototype's bridge binds beside the
/// file calls: they move the directory `open` and `load` resolve against, so a
/// session can walk the tree the way the shell's `cd` does.
const CHANGE_DIR: i64 = 67;
const CWD: i64 = 68;
const PWD: i64 = 69;

/// Version 6's one call: a name leaves its directory, so the path no longer
/// lists or opens.
const UNLINK: i64 = 70;

/// The names the shell installs, and the ids behind them.
const FILES: [(&[u8], i64); 14] = [
    (b"open", OPEN_FILE),
    (b"close", CLOSE_FILE),
    (b"read", READ_FILE),
    (b"write", WRITE_FILE),
    (b"scan", SCAN_DIRECTORY),
    (b"load", LOAD),
    (b"current-output", CURRENT_OUTPUT),
    (b"set-output!", SET_OUTPUT),
    (b"errno?", ERRNO_P),
    (b"errno-symbol", ERRNO_SYMBOL),
    (b"cd", CHANGE_DIR),
    (b"cwd", CWD),
    (b"pwd", PWD),
    (b"unlink", UNLINK),
];

/// Syscall numbers, mirrored from `src/os/abi.js`. The shell owns the same list;
/// this one is what a primitive reaches the machine with.
const SYS_OPEN: i32 = 8;
const SYS_CLOSE: i32 = 9;
const SYS_READ: i32 = 10;
const SYS_SEEK: i32 = 12;
const SYS_WRITE_FILE: i32 = 11;
const SYS_SCAN: i32 = 13;
const SYS_UNLINK: i32 = 14;

/// `open`'s flags, from `src/fs/status.js`.
const OPEN_READ: i32 = 1;
const OPEN_WRITE: i32 = 2;

/// How long a path a program hands the filesystem may be.
const PATH_LIMIT: usize = 96;

/// Where a path and a run of bytes are staged for a syscall.
const STAGE_CAPACITY: usize = 256;

/// `seek`'s whence values, from `src/fs/status.js`.
const SEEK_START: i32 = 0;
const SEEK_END: i32 = 2;

/// The most of the heap one loaded file may take. A file bigger than this is
/// refused rather than cut, because a script whose end went missing would be a
/// bug in the kernel and not in the script.
const LOAD_LIMIT: i32 = 1024 * 1024;

/// How much room a provider that cannot answer its own size is given to start
/// with: the block doubles until the file ends or `LOAD_LIMIT` does.
const LOAD_CHUNK: u32 = 8192;

/// Bytes a string one call builds may take, so the work fits a stack buffer.
const STRING_CAPACITY: usize = 128;

/// Elements a quasiquoted template may have at one level.
const QUASI_CAPACITY: usize = 32;

/// Every primitive the root frame binds: its name and its number.
const PRIMITIVES: [(&[u8], i64); 56] = [
    (b"+", ADD),
    (b"-", SUBTRACT),
    (b"*", MULTIPLY),
    (b"/", DIVIDE),
    (b"quotient", QUOTIENT),
    (b"remainder", REMAINDER),
    (b"modulo", MODULO),
    (b"abs", ABS),
    (b"min", MINIMUM),
    (b"max", MAXIMUM),
    (b"=", NUMERIC_EQUAL),
    (b"<", LESS),
    (b">", GREATER),
    (b"<=", LESS_EQUAL),
    (b">=", GREATER_EQUAL),
    (b"zero?", ZERO),
    (b"even?", EVEN),
    (b"odd?", ODD),
    (b"not", NOT),
    (b"cons", CONS_CELL),
    (b"car", CAR),
    (b"cdr", CDR),
    (b"list", LIST),
    (b"length", LENGTH),
    (b"append", APPEND),
    (b"reverse", REVERSE),
    (b"list-ref", LIST_REF),
    (b"null?", NULL),
    (b"pair?", PAIR),
    (b"list?", LIST_P),
    (b"eq?", EQ),
    (b"equal?", EQUAL),
    (b"number?", NUMBER_P),
    (b"symbol?", SYMBOL_P),
    (b"boolean?", BOOLEAN_P),
    (b"string?", STRING_P),
    (b"char?", CHAR_P),
    (b"procedure?", PROCEDURE_P),
    (b"string-append", STRING_APPEND),
    (b"string-length", STRING_LENGTH),
    (b"substring", SUBSTRING),
    (b"string-upcase", STRING_UPCASE),
    (b"string-downcase", STRING_DOWNCASE),
    (b"string-split", STRING_SPLIT),
    (b"string-join", STRING_JOIN),
    (b"string->number", STRING_TO_NUMBER),
    (b"number->string", NUMBER_TO_STRING),
    (b"string-ref", STRING_REF),
    (b"string->symbol", STRING_TO_SYMBOL),
    (b"symbol->string", SYMBOL_TO_STRING),
    (b"string", STRING_FROM_CHARS),
    (b"error", ERROR_RAISE),
    (b"error-object-message", ERROR_MESSAGE),
    (b"display", DISPLAY),
    (b"write", WRITE),
    (b"newline", NEWLINE),
];

/// What a failure says when nothing better is known: a form the evaluator could
/// not make sense of.
const BAD_FORM: &[u8] = b"malformed form";

/// What a form says when it nests calls deeper than the evaluator goes. The cap
/// is there to keep the kernel's fixed stack, not because the form is wrong, so
/// it must not borrow the words for a form that could not be read.
const TOO_DEEP: &[u8] = b"too deep: this form nests more calls than the evaluator allows";

/// What an integer's own arithmetic says when it runs out of range.
const OVERFLOW: &[u8] = b"integer overflow";

/// Record a failure's message and answer the code that unwinds with it.
///
/// A failure walks out of the evaluator as an `i32` code, which cannot carry
/// words, and threading a message through every signature would cost every
/// caller that never fails. So the failure writes its words into the module's
/// failure buffer and unwinds with the code; a `guard` reads the words back when
/// it catches, which is the only place they are wanted.
///
/// @param message what went wrong, in words a person can act on
/// @returns the code the caller returns
fn fail(message: &[u8]) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(message);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// Record a failure's message and the value it is about.
///
/// @param prefix what went wrong, with the words it leads with
/// @param arena where the value lives
/// @param detail the value to print after the prefix, as `repr()` prints it
/// @returns the code the caller returns
fn fail_about(prefix: &[u8], arena: &Arena, detail: u32) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(prefix);
    let _ = writer.value(arena, detail);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// Record a failure about a value that is not the type the primitive wanted.
///
/// @param bytes a string's bytes
/// @returns how many characters it holds
fn point_count(bytes: &[u8]) -> usize {
    // A continuation byte is part of the character before it, so the ones that
    // are not continuations are the characters.
    bytes.iter().filter(|byte| (**byte & 0xC0) != 0x80).count()
}

/// @param bytes a string's bytes
/// @param index which character
/// @returns its code point and where its bytes start, or `None`
fn point_at(bytes: &[u8], index: usize) -> Option<(u32, usize)> {
    let mut at = 0usize;
    let mut seen = 0usize;
    while at < bytes.len() {
        let (code, width) = decode_point(&bytes[at..]);
        if seen == index {
            return Some((code, at));
        }
        seen += 1;
        at += width;
    }
    None
}

/// @param bytes a string's bytes
/// @param index which character
/// @returns where its bytes start, or the end of the string
fn byte_offset(bytes: &[u8], index: usize) -> usize {
    match point_at(bytes, index) {
        Some((_, at)) => at,
        None => bytes.len(),
    }
}

/// Record a failure about a range that does not fit the string it names.
///
/// @param id the primitive's number
/// @param start where the range began
/// @param end where it ended
/// @returns the code the caller returns
fn range_words_failure(id: i64, start: i64, end: i64) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(primitive_name(id));
    let _ = writer.text(b": bad range ");
    let _ = writer.integer(start);
    let _ = writer.text(b"..");
    let _ = writer.integer(end);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// @param id the primitive's number
/// @param tail what was expected, with the words it leads with
/// @param arena where the value lives
/// @param detail the value to print after the words, as `repr()` prints it
/// @returns the code the caller returns
fn named_about(id: i64, tail: &[u8], arena: &Arena, detail: u32) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(primitive_name(id));
    let _ = writer.text(b": ");
    let _ = writer.text(tail);
    let _ = writer.value(arena, detail);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// Record a failure a primitive names itself in.
///
/// @param id the primitive's number
/// @param tail what went wrong, after `name: `
/// @returns the code the caller returns
fn named_failure(id: i64, tail: &[u8]) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(primitive_name(id));
    let _ = writer.text(b": ");
    let _ = writer.text(tail);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// Record a failure about an index that is not in range.
///
/// @param id the primitive's number
/// @param index the index it was given
/// @returns the code the caller returns
fn range_failure(id: i64, index: i64) -> i32 {
    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(primitive_name(id));
    let _ = writer.text(b": index ");
    let _ = writer.integer(index);
    let _ = writer.text(b" out of range");
    set_failure_length(writer.at());
    ERR_EVAL
}

/// Record the failure of a call whose arguments do not fit its arity, worded the
/// way the prototype words it.
///
/// @param id the primitive's number
/// @param min fewest arguments it accepts
/// @param max most arguments it accepts, `u8::MAX` for any
/// @param got how many it was given
/// @returns the code the caller returns
fn arity_failure(id: i64, min: u8, max: u8, got: usize) -> i32 {
    const ANY: u8 = u8::MAX;

    let mut writer = Writer::onto(Target::Failure, 0);
    let _ = writer.text(primitive_name(id));
    let _ = writer.text(b": expected ");
    let _ = writer.integer(i64::from(min));
    if max == ANY {
        let _ = writer.text(b"..n");
    } else if min != max {
        let _ = writer.text(b"..");
        let _ = writer.integer(i64::from(max));
    }
    let _ = writer.text(b" arguments, got ");
    let _ = writer.integer(got as i64);
    set_failure_length(writer.at());
    ERR_EVAL
}

/// @param id a primitive's number
/// @returns the name it is bound by
fn primitive_name(id: i64) -> &'static [u8] {
    // The filesystem names are installed by the shell rather than by a bare
    // session, so they live in their own table — and a failure from one of them
    // still has to say which call it came from.
    let table: &[(&[u8], i64)] = if id >= OPEN_FILE { &FILES } else { &PRIMITIVES };
    let mut at = 0usize;
    while at < table.len() {
        let entry = table[at];
        if entry.1 == id {
            return entry.0;
        }
        at += 1;
    }
    b"primitive"
}

/// @returns the frame table, for reading
/// @returns where the frame table is once it has been allocated
fn frame_pointer() -> Option<*mut Frame> {
    crate::table(FRAME_TABLE, (FRAME_CAPACITY * core::mem::size_of::<Frame>()) as u32)
        .map(|at| at as usize as *mut Frame)
}

/// @returns where the binding table is once it has been allocated
fn binding_pointer() -> Option<*mut Binding> {
    crate::table(BINDING_TABLE, (BINDING_CAPACITY * core::mem::size_of::<Binding>()) as u32)
        .map(|at| at as usize as *mut Binding)
}

/// @returns the frame table, for reading; empty when the heap cannot hold it
fn frames() -> &'static [Frame] {
    match frame_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts(base, FRAME_CAPACITY) },
        None => &[],
    }
}

/// @returns the frame table, for writing; empty when the heap cannot hold it
fn frames_mut() -> &'static mut [Frame] {
    match frame_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts_mut(base, FRAME_CAPACITY) },
        None => &mut [],
    }
}

/// @returns the binding table, for reading
fn bindings() -> &'static [Binding] {
    match binding_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts(base, BINDING_CAPACITY) },
        None => &[],
    }
}

/// @returns the binding table, for writing
fn bindings_mut() -> &'static mut [Binding] {
    match binding_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts_mut(base, BINDING_CAPACITY) },
        None => &mut [],
    }
}

/// Everything one call builds and the budget it has, which a fresh call resets.
struct Machine {
    used_frames: u32,
    used_bindings: u32,
    steps: u32,
}

impl Machine {
    /// @returns a machine that has made no frames and spent no steps
    fn new() -> Self {
        Machine {
            used_frames: 0,
            used_bindings: 0,
            steps: 0,
        }
    }

    /// @param frames how many frames a session has already made
    /// @param bindings how many bindings it has already made
    /// @returns the machine the last line left behind
    fn resume(frames: u32, bindings: u32) -> Self {
        Machine {
            used_frames: frames,
            used_bindings: bindings,
            steps: 0,
        }
    }

    /// @returns the two counters, so a session can pick up where it stopped
    fn counters(&self) -> (u32, u32) {
        (self.used_frames, self.used_bindings)
    }

    /// Spend one step of the form's budget.
    ///
    /// @returns `Ok`, or `ERR_EVAL` when the budget is gone
    fn step(&mut self) -> Result<(), i32> {
        // A call the host has not answered yet unwinds the evaluation here, at
        // the next step, so nothing else in the form runs on a half-answer.
        if crate::waiting() {
            return Err(ERR_WAIT);
        }
        self.steps += 1;
        if self.steps > STEP_LIMIT {
            return Err(fail(BAD_FORM));
        }
        Ok(())
    }

    /// @param parent the enclosing frame, or `NO_FRAME`
    /// @returns the new frame's index, or `ERR_FULL`
    fn frame(&mut self, parent: u32) -> Result<u32, i32> {
        if self.used_frames as usize >= FRAME_CAPACITY {
            return Err(ERR_FULL);
        }
        let index = self.used_frames;
        frames_mut()[index as usize] = Frame {
            parent,
            head: NO_FRAME,
        };
        self.used_frames += 1;
        Ok(index)
    }

    /// @param binding the binding to add
    /// @returns its index, or `ERR_FULL`
    fn binding(&mut self, binding: Binding) -> Result<u32, i32> {
        if self.used_bindings as usize >= BINDING_CAPACITY {
            return Err(ERR_FULL);
        }
        let index = self.used_bindings;
        bindings_mut()[index as usize] = binding;
        self.used_bindings += 1;
        Ok(index)
    }

    /// Bind a name in a frame, shadowing anything it had.
    ///
    /// @param arena where the names live
    /// @param frame the frame to bind in
    /// @param name the name, a symbol's slot
    /// @param value what it is bound to
    /// @returns `Ok`, or `ERR_FULL`
    fn define(&mut self, arena: &Arena, frame: u32, name: u32, value: u32) -> Result<(), i32> {
        if frame >= self.used_frames {
            return Err(fail(BAD_FORM));
        }
        let head = frames()[frame as usize].head;
        let binding = self.binding(Binding { name, value, next: head })?;
        let _ = arena;
        frames_mut()[frame as usize].head = binding;
        Ok(())
    }

    /// Find a name's value, walking outwards through the frames.
    ///
    /// @param arena where the names live
    /// @param wanted the name to find, a symbol's slot
    /// @param frame the frame to start in
    /// @returns the value's slot
    fn lookup(&self, arena: &Arena, wanted: u32, frame: u32) -> Result<u32, i32> {
        let name = arena.get(wanted)?;
        let bytes = arena.bytes_of(name)?;

        let mut scope = frame;
        while scope != NO_FRAME {
            if scope >= self.used_frames {
                return Err(fail(BAD_FORM));
            }
            let mut at = frames()[scope as usize].head;
            while at != NO_FRAME {
                let binding = at as usize;
                if binding >= self.used_bindings as usize {
                    return Err(fail(BAD_FORM));
                }
                let bound = bindings()[binding];
                if arena.bytes_of(arena.get(bound.name)?)? == bytes {
                    return Ok(bound.value);
                }
                at = bound.next;
            }
            scope = frames()[scope as usize].parent;
        }
        Err(fail_about(b"unbound variable: ", arena, wanted))
    }

    /// Change a name's value where it is bound, as `set!` does.
    ///
    /// @param arena where the names live
    /// @param wanted the name to change
    /// @param value the new value
    /// @param frame the frame to start in
    /// @returns `Ok`, or `ERR_EVAL` when nothing binds the name
    fn assign(&mut self, arena: &Arena, wanted: u32, value: u32, frame: u32) -> Result<(), i32> {
        let name = arena.get(wanted)?;
        let bytes = arena.bytes_of(name)?;

        let mut scope = frame;
        while scope != NO_FRAME {
            if scope >= self.used_frames {
                return Err(fail(BAD_FORM));
            }
            let mut at = frames()[scope as usize].head;
            while at != NO_FRAME {
                let binding = at as usize;
                if binding >= self.used_bindings as usize {
                    return Err(fail(BAD_FORM));
                }
                if arena.bytes_of(arena.get(bindings()[binding].name)?)? == bytes {
                    bindings_mut()[binding].value = value;
                    return Ok(());
                }
                at = bindings()[binding].next;
            }
            scope = frames()[scope as usize].parent;
        }
        Err(fail_about(b"set!: unbound variable: ", arena, wanted))
    }

    /// Build the root frame: every primitive, bound by name.
    ///
    /// @param arena where the names and values are built
    /// @returns the root frame's index
    fn root(&mut self, arena: &mut Arena) -> Result<u32, i32> {
        let frame = self.frame(NO_FRAME)?;
        for (name, id) in PRIMITIVES {
            let symbol = arena.text(name, SYMBOL)?;
            let primitive = arena.slot(Slot {
                tag: PROCEDURE,
                value: id,
                ..crate::reader::EMPTY_SLOT
            })?;
            self.define(arena, frame, symbol, primitive)?;
        }
        Ok(frame)
    }

    /// Read and evaluate a file's forms, in the session's frame.
    ///
    /// A script's values are not printed and its output is left queued: the line
    /// that asked for the load flushes what the script displayed before it prints
    /// the load's own answer, which is the order the prototype had.
    ///
    /// @param arena where the file's values are built
    /// @param base where its text starts in the heap
    /// @param length how many bytes it took
    /// @returns `Ok`, or the failure that stopped it
    fn load_forms(&mut self, arena: &mut Arena, base: u32, length: usize) -> Result<(), i32> {
        let frame = session().root;
        let mut reader = Reader::at_address(base, length);
        while !reader.at_end() {
            let form = reader.form(arena)?;
            self.eval(arena, form, frame, 0)?;
        }
        Ok(())
    }

    /// Evaluate one form in a frame.
    ///
    /// @param arena where values are built
    /// @param form the form to evaluate
    /// @param frame the frame its names resolve in
    /// @param depth how many calls deep it sits
    /// @returns the value's slot
    fn eval(&mut self, arena: &mut Arena, form: u32, frame: u32, depth: u32) -> Result<u32, i32> {
        if depth > MAX_DEPTH {
            return Err(fail(TOO_DEEP));
        }
        self.step()?;

        let slot = arena.get(form)?;
        match slot.tag {
            SYMBOL => self.lookup(arena, form, frame),
            CONS => self.call_form(arena, form, frame, depth),
            _ => Ok(form),
        }
    }

    /// Evaluate a form that is a list: a special form, or an application.
    ///
    /// @param arena where values are built
    /// @param form the list's first cell
    /// @param frame the frame its names resolve in
    /// @param depth how many calls deep it sits
    /// @returns the value's slot
    fn call_form(&mut self, arena: &mut Arena, form: u32, frame: u32, depth: u32) -> Result<u32, i32> {
        let mut items = [0u32; MAX_FORM];
        let count = form_items(arena, form, &mut items)?;

        let head = arena.get(items[0])?;
        if head.tag == SYMBOL {
            let name = arena.bytes_of(head)?;
            if is_special(name) {
                return self.special(arena, name, &items[..count], frame, depth);
            }
        }

        let proc = self.eval(arena, items[0], frame, depth)?;
        let mut args = [0u32; MAX_FORM];
        for (index, item) in items[1..count].iter().enumerate() {
            args[index] = self.eval(arena, *item, frame, depth)?;
        }
        self.call(arena, proc, &args[..count - 1], frame, depth)
    }

    /// Run one special form. `name` is checked by `is_special` first, so the
    /// default branch is unreachable and answers an error if the two drift
    /// apart.
    ///
    /// @param arena where values are built
    /// @param name which form it is
    /// @param items the form's elements, head included
    /// @param frame the frame its names resolve in
    /// @param depth how many calls deep it sits
    /// @returns the value's slot
    fn special(
        &mut self,
        arena: &mut Arena,
        name: &[u8],
        items: &[u32],
        frame: u32,
        depth: u32,
    ) -> Result<u32, i32> {
        match name {
            b"quote" => {
                if items.len() != 2 {
                    return Err(fail(BAD_FORM));
                }
                Ok(items[1])
            }

            b"if" => {
                if items.len() < 3 || items.len() > 4 {
                    return Err(fail(BAD_FORM));
                }
                let test = self.eval(arena, items[1], frame, depth)?;
                if self.truthy(arena, test)? {
                    return self.eval(arena, items[2], frame, depth);
                }
                match items.get(3) {
                    Some(other) => self.eval(arena, *other, frame, depth),
                    None => arena.nil(),
                }
            }

            b"define" => {
                if items.len() < 3 {
                    return Err(fail(BAD_FORM));
                }
                let target = arena.get(items[1])?;
                if target.tag == SYMBOL {
                    let value = self.eval(arena, items[2], frame, depth)?;
                    self.define(arena, frame, items[1], value)?;
                    return arena.nil();
                }
                if target.tag != CONS {
                    return Err(fail(BAD_FORM));
                }

                let mut target_items = [0u32; MAX_FORM];
                let signature = form_items(arena, items[1], &mut target_items)?;
                if signature == 0 {
                    return Err(fail(BAD_FORM));
                }
                let proc_name = arena.get(target_items[0])?;
                if proc_name.tag != SYMBOL {
                    return Err(fail(BAD_FORM));
                }
                for param in &target_items[1..signature] {
                    if arena.get(*param)?.tag != SYMBOL {
                        return Err(fail(BAD_FORM));
                    }
                }
                let params_list = list_items(arena, &target_items[1..signature])?;
                let body = list_items(arena, &items[2..])?;
                let procedure = arena.slot(Slot {
                    tag: PROCEDURE,
                    value: 0,
                    start: frame,
                    length: target_items[0],
                    head: params_list,
                    tail: body,
                })?;
                self.define(arena, frame, target_items[0], procedure)?;
                arena.nil()
            }

            b"set!" => {
                if items.len() != 3 {
                    return Err(fail(BAD_FORM));
                }
                let target = arena.get(items[1])?;
                if target.tag != SYMBOL {
                    return Err(fail(BAD_FORM));
                }
                let value = self.eval(arena, items[2], frame, depth)?;
                self.assign(arena, items[1], value, frame)?;
                arena.nil()
            }

            b"lambda" => {
                if items.len() < 3 {
                    return Err(fail(BAD_FORM));
                }
                let params = arena.get(items[1])?;
                if params.tag != NIL && params.tag != CONS {
                    return Err(fail(BAD_FORM));
                }
                let mut param_items = [0u32; MAX_FORM];
                let count = form_items(arena, items[1], &mut param_items)?;
                for param in &param_items[..count] {
                    if arena.get(*param)?.tag != SYMBOL {
                        return Err(fail(BAD_FORM));
                    }
                }
                let params_list = list_items(arena, &param_items[..count])?;
                let body = list_items(arena, &items[2..])?;
                let name = arena.text(b"lambda", SYMBOL)?;
                arena.slot(Slot {
                    tag: PROCEDURE,
                    value: 0,
                    start: frame,
                    length: name,
                    head: params_list,
                    tail: body,
                })
            }

            b"let" | b"let*" => {
                if items.len() < 3 {
                    return Err(fail(BAD_FORM));
                }
                let bindings_form = arena.get(items[1])?;
                if bindings_form.tag == SYMBOL {
                    // Named `let` builds a procedure and calls it, which is how a
                    // loop is written when there is no mutation in reach.
                    if name == b"let*" {
                        return Err(fail(BAD_FORM));
                    }
                    return self.named_let(arena, items, frame, depth);
                }
                let inner = self.frame(frame)?;
                let sequential = name == b"let*";

                let mut cursor = items[1];
                loop {
                    let pair = arena.get(cursor)?;
                    if pair.tag == NIL {
                        break;
                    }
                    if pair.tag != CONS {
                        return Err(fail(BAD_FORM));
                    }
                    // Each element is one binding, `(name init)`: exactly two.
                    let entry = arena.get(pair.head)?;
                    if entry.tag != CONS {
                        return Err(fail(BAD_FORM));
                    }
                    let key = arena.get(entry.head)?;
                    if key.tag != SYMBOL {
                        return Err(fail(BAD_FORM));
                    }
                    let init = arena.get(entry.tail)?;
                    if init.tag != CONS {
                        return Err(fail(BAD_FORM));
                    }
                    let more = arena.get(init.tail)?;
                    if more.tag != NIL {
                        return Err(fail(BAD_FORM));
                    }
                    let scope = if sequential { inner } else { frame };
                    let value = self.eval(arena, init.head, scope, depth)?;
                    self.define(arena, inner, entry.head, value)?;
                    cursor = pair.tail;
                }

                self.body(arena, &items[2..], inner, depth)
            }

            b"begin" => self.body(arena, &items[1..], frame, depth),

            b"and" => {
                let mut result = arena.boolean(true)?;
                for item in &items[1..] {
                    result = self.eval(arena, *item, frame, depth)?;
                    if !self.truthy(arena, result)? {
                        return arena.boolean(false);
                    }
                }
                Ok(result)
            }

            b"or" => {
                for item in &items[1..] {
                    let result = self.eval(arena, *item, frame, depth)?;
                    if self.truthy(arena, result)? {
                        return Ok(result);
                    }
                }
                arena.boolean(false)
            }

            b"when" | b"unless" => {
                if items.len() < 3 {
                    return Err(fail(BAD_FORM));
                }
                let test = self.eval(arena, items[1], frame, depth)?;
                let pass = self.truthy(arena, test)?;
                if (name == b"when") == pass {
                    return self.body(arena, &items[2..], frame, depth);
                }
                arena.nil()
            }

            b"do" => self.do_form(arena, items, frame, depth),

            b"guard" => self.guard(arena, items, frame, depth),

            b"quasiquote" => {
                if items.len() != 2 {
                    return Err(fail(BAD_FORM));
                }
                self.quasi(arena, items[1], frame, 1, depth)
            }

            b"cond" => {
                for clause in &items[1..] {
                    let mut parts = [0u32; MAX_FORM];
                    let count = form_items(arena, *clause, &mut parts)?;
                    if count == 0 {
                        return Err(fail(BAD_FORM));
                    }
                    let test = arena.get(parts[0])?;
                    if test.tag == SYMBOL && arena.bytes_of(test)? == b"else" {
                        return self.body(arena, &parts[1..count], frame, depth);
                    }
                    let value = self.eval(arena, parts[0], frame, depth)?;
                    if self.truthy(arena, value)? {
                        if count == 1 {
                            return Ok(value);
                        }
                        return self.body(arena, &parts[1..count], frame, depth);
                    }
                }
                arena.nil()
            }

            _ => Err(fail(BAD_FORM)),
        }
    }

    /// Evaluate forms in order and answer the last one's value, or `()`.
    ///
    /// @param arena where values are built
    /// @param forms the forms to run
    /// @param frame the frame they run in
    /// @param depth how many calls deep they sit
    /// @returns the last form's value
    fn body(&mut self, arena: &mut Arena, forms: &[u32], frame: u32, depth: u32) -> Result<u32, i32> {
        let mut result = arena.nil()?;
        for form in forms {
            result = self.eval(arena, *form, frame, depth)?;
        }
        Ok(result)
    }

    /// Run a named `let`: bind the names it is given, make the procedure they
    /// close over, and call it. `(let loop ((i 0)) body…)` is a loop written as
    /// recursion, and this is the form that makes it one.
    ///
    /// @param arena where values are built
    /// @param items the form's elements, head included
    /// @param frame the frame the initial values run in
    /// @param depth how many calls deep it sits
    /// @returns the first call's value
    fn named_let(
        &mut self,
        arena: &mut Arena,
        items: &[u32],
        frame: u32,
        depth: u32,
    ) -> Result<u32, i32> {
        if items.len() < 3 {
            return Err(fail(BAD_FORM));
        }

        let mut names = [0u32; MAX_FORM];
        let mut values = [0u32; MAX_FORM];
        let mut count = 0usize;
        let mut cursor = items[2];
        loop {
            let cell = arena.get(cursor)?;
            if cell.tag == NIL {
                break;
            }
            if cell.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            let entry = arena.get(cell.head)?;
            if entry.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            let key = arena.get(entry.head)?;
            if key.tag != SYMBOL {
                return Err(fail(BAD_FORM));
            }
            let init = arena.get(entry.tail)?;
            if init.tag != CONS || arena.get(init.tail)?.tag != NIL {
                return Err(fail(BAD_FORM));
            }
            if count >= MAX_FORM {
                return Err(ERR_FULL);
            }
            names[count] = entry.head;
            values[count] = self.eval(arena, init.head, frame, depth)?;
            count += 1;
            cursor = cell.tail;
        }

        let loop_frame = self.frame(frame)?;
        let params = list_items(arena, &names[..count])?;
        let body = list_items(arena, &items[3..])?;
        let procedure = arena.slot(Slot {
            tag: PROCEDURE,
            value: 0,
            start: loop_frame,
            length: items[1],
            head: params,
            tail: body,
        })?;
        self.define(arena, loop_frame, items[1], procedure)?;
        self.call(arena, procedure, &values[..count], frame, depth)
    }

    /// Run a `do`: initialise its names, then repeat — test, body, step — until
    /// the test holds, answering its result. A name with no step keeps its value.
    ///
    /// @param arena where values are built
    /// @param items the form's elements, head included
    /// @param frame the frame the initials run in
    /// @param depth how many calls deep it sits
    /// @returns the test's result
    fn do_form(
        &mut self,
        arena: &mut Arena,
        items: &[u32],
        frame: u32,
        depth: u32,
    ) -> Result<u32, i32> {
        if items.len() < 3 {
            return Err(fail(BAD_FORM));
        }
        let specs = arena.get(items[1])?;
        if specs.tag != NIL && specs.tag != CONS {
            return Err(fail(BAD_FORM));
        }
        if arena.get(items[2])?.tag != CONS {
            return Err(fail(BAD_FORM));
        }

        let loop_frame = self.frame(frame)?;
        let mut names = [0u32; MAX_FORM];
        let mut count = 0usize;
        let mut cursor = items[1];
        loop {
            let cell = arena.get(cursor)?;
            if cell.tag == NIL {
                break;
            }
            if cell.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            let spec = arena.get(cell.head)?;
            if spec.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            let key = arena.get(spec.head)?;
            if key.tag != SYMBOL {
                return Err(fail(BAD_FORM));
            }
            let init = arena.get(spec.tail)?;
            if init.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            if count >= MAX_FORM {
                return Err(ERR_FULL);
            }
            let value = self.eval(arena, init.head, frame, depth)?;
            self.define(arena, loop_frame, spec.head, value)?;
            names[count] = spec.head;
            count += 1;
            cursor = cell.tail;
        }

        let mut test = [0u32; MAX_FORM];
        let test_count = list_into(arena, items[2], &mut test)?;
        if test_count == 0 {
            return Err(fail(BAD_FORM));
        }

        loop {
            self.step()?;
            let done = self.eval(arena, test[0], loop_frame, depth)?;
            if self.truthy(arena, done)? {
                return if test_count > 1 {
                    self.body(arena, &test[1..test_count], loop_frame, depth)
                } else {
                    arena.nil()
                };
            }
            self.body(arena, &items[3..], loop_frame, depth)?;

            let mut next = [0u32; MAX_FORM];
            let mut at = 0usize;
            let mut cursor = items[1];
            while at < count {
                let cell = arena.get(cursor)?;
                let spec = arena.get(cell.head)?;
                let rest = arena.get(spec.tail)?;
                let more = arena.get(rest.tail)?;
                next[at] = if more.tag == CONS {
                    self.eval(arena, more.head, loop_frame, depth)?
                } else {
                    self.lookup(arena, names[at], loop_frame)?
                };
                at += 1;
                cursor = cell.tail;
            }
            for (index, name) in names[..count].iter().enumerate() {
                self.assign(arena, *name, next[index], loop_frame)?;
            }
        }
    }

    /// Run a `guard`: evaluate its body, and when that fails, bind an error object
    /// to its variable and try its clauses in order. A clause that matches none
    /// raises the original failure again.
    ///
    /// The object it binds carries the words the failure wrote into the failure
    /// buffer, which is what the prototype's message is.
    ///
    /// @param arena where values are built
    /// @param items the form's elements, head included
    /// @param frame the frame the body runs in
    /// @param depth how many calls deep it sits
    /// @returns the body's value, or the clause's
    fn guard(
        &mut self,
        arena: &mut Arena,
        items: &[u32],
        frame: u32,
        depth: u32,
    ) -> Result<u32, i32> {
        if items.len() < 3 {
            return Err(fail(BAD_FORM));
        }
        let spec = arena.get(items[1])?;
        if spec.tag != CONS {
            return Err(fail(BAD_FORM));
        }
        let variable = arena.get(spec.head)?;
        if variable.tag != SYMBOL {
            return Err(fail(BAD_FORM));
        }

        let code = match self.body(arena, &items[2..], frame, depth) {
            Ok(value) => return Ok(value),
            Err(code) => code,
        };
        // `ERR_FULL` is the kernel running out of room, not a form failing.
        if code != ERR_EVAL {
            return Err(code);
        }

        let scope = self.frame(frame)?;
        // The words the failure left, copied before a clause of this guard can
        // fail and write over them.
        let message = arena.text(failure_text(), TEXT)?;
        let object = arena.slot(Slot {
            tag: ERROR,
            value: 0,
            head: message,
            ..EMPTY_SLOT
        })?;
        self.define(arena, scope, spec.head, object)?;

        let mut cursor = spec.tail;
        loop {
            let cell = arena.get(cursor)?;
            if cell.tag == NIL {
                break;
            }
            if cell.tag != CONS {
                return Err(fail(BAD_FORM));
            }
            let mut clause = [0u32; MAX_FORM];
            let count = list_into(arena, cell.head, &mut clause)?;
            if count == 0 {
                return Err(fail(BAD_FORM));
            }
            if symbol_is(arena, clause[0], b"else")? {
                return self.body(arena, &clause[1..count], scope, depth);
            }
            let test = self.eval(arena, clause[0], scope, depth)?;
            if self.truthy(arena, test)? {
                return if count == 1 {
                    arena.boolean(true)
                } else {
                    self.body(arena, &clause[1..count], scope, depth)
                };
            }
            cursor = cell.tail;
        }
        // No clause matched: raise the original failure again, with the words
        // this guard has already copied.
        let words = arena.get(message)?;
        Err(fail(arena.bytes_of(words)?))
    }

    /// Fill in a quasiquoted template: `unquote`d parts are evaluated, and at one
    /// level down `unquote-splicing`d parts are spliced in where they stand.
    ///
    /// @param arena where the rebuilt template is built
    /// @param form the template, one level's worth
    /// @param frame the frame the unquoted parts run in
    /// @param depth how many quasiquotes deep this level sits
    /// @param eval_depth how many calls deep the evaluation sits
    /// @returns the template with its unquoted parts filled in
    fn quasi(
        &mut self,
        arena: &mut Arena,
        form: u32,
        frame: u32,
        depth: u32,
        eval_depth: u32,
    ) -> Result<u32, i32> {
        if eval_depth > MAX_DEPTH {
            return Err(fail(BAD_FORM));
        }
        let slot = arena.get(form)?;
        if slot.tag != CONS {
            // An atom, a string or the empty list stands for itself.
            return Ok(form);
        }

        let mut items = [0u32; QUASI_CAPACITY];
        let count = list_into(arena, form, &mut items)?;

        if count == 2 && symbol_is(arena, items[0], b"unquote")? {
            if depth == 1 {
                return self.eval(arena, items[1], frame, eval_depth);
            }
            let inner = self.quasi(arena, items[1], frame, depth - 1, eval_depth)?;
            return wrap(arena, items[0], inner);
        }
        if count == 2 && symbol_is(arena, items[0], b"quasiquote")? {
            let inner = self.quasi(arena, items[1], frame, depth + 1, eval_depth)?;
            return wrap(arena, items[0], inner);
        }

        let mut out = [0u32; QUASI_CAPACITY * 2];
        let mut used = 0usize;
        for item in &items[..count] {
            if depth == 1 && arena.get(*item)?.tag == CONS {
                let mut parts = [0u32; 3];
                let inner = list_into(arena, *item, &mut parts)?;
                if inner == 2 && symbol_is(arena, parts[0], b"unquote-splicing")? {
                    let value = self.eval(arena, parts[1], frame, eval_depth)?;
                    let mut cursor = value;
                    loop {
                        let cell = arena.get(cursor)?;
                        match cell.tag {
                            NIL => break,
                            CONS => {
                                if used >= out.len() {
                                    return Err(ERR_FULL);
                                }
                                out[used] = cell.head;
                                used += 1;
                                cursor = cell.tail;
                            }
                            _ => return Err(fail(BAD_FORM)),
                        }
                    }
                    continue;
                }
            }
            if used >= out.len() {
                return Err(ERR_FULL);
            }
            out[used] = self.quasi(arena, *item, frame, depth, eval_depth)?;
            used += 1;
        }
        list_items(arena, &out[..used])
    }

    /// @param arena where values live
    /// @param value the value to test
    /// @returns whether it counts as true, which is everything but `#f`
    fn truthy(&self, arena: &Arena, value: u32) -> Result<bool, i32> {
        let slot = arena.get(value)?;
        Ok(slot.tag != BOOL || slot.value != 0)
    }

    /// Call a value: a primitive by number, a procedure by binding parameters.
    ///
    /// @param arena where values are built
    /// @param proc the value being called
    /// @param args the evaluated arguments
    /// @param frame the frame the call sits in
    /// @param depth how many calls deep it sits
    /// @returns the call's value
    fn call(
        &mut self,
        arena: &mut Arena,
        proc: u32,
        args: &[u32],
        frame: u32,
        depth: u32,
    ) -> Result<u32, i32> {
        if depth > MAX_DEPTH {
            return Err(fail(BAD_FORM));
        }
        let slot = arena.get(proc)?;
        if slot.tag != PROCEDURE {
            return Err(fail_about(b"not a procedure: ", arena, proc));
        }
        if slot.value != 0 {
            return self.primitive(arena, slot.value, args);
        }

        let mut params = [0u32; MAX_FORM];
        let count = form_items(arena, slot.head, &mut params)?;
        if count != args.len() {
            let mut writer = Writer::onto(Target::Failure, 0);
            let name = arena.get(slot.length)?;
            let _ = writer.text(arena.bytes_of(name)?);
            let _ = writer.text(b": expected ");
            let _ = writer.integer(count as i64);
            let _ = writer.text(b" arguments, got ");
            let _ = writer.integer(args.len() as i64);
            set_failure_length(writer.at());
            return Err(ERR_EVAL);
        }
        let scope = self.frame(slot.start as u32)?;
        for (index, param) in params[..count].iter().enumerate() {
            let value = args[index];
            self.define(arena, scope, *param, value)?;
        }

        let _ = frame;
        let mut forms = [0u32; MAX_FORM];
        let body_count = form_items(arena, slot.tail, &mut forms)?;
        self.body(arena, &forms[..body_count], scope, depth + 1)
    }

    /// Run one primitive.
    ///
    /// @param arena where values are built
    /// @param id the primitive's number
    /// @param args the evaluated arguments
    /// @returns the call's value
    #[inline(never)]
    fn primitive(&mut self, arena: &mut Arena, id: i64, args: &[u32]) -> Result<u32, i32> {
        let (min, max) = arity(id)?;
        if args.len() < min as usize || args.len() > max as usize {
            return Err(arity_failure(id, min, max, args.len()));
        }

        match id {
            ADD | MULTIPLY | SUBTRACT => {
                if args.is_empty() {
                    return arena.integer(if id == MULTIPLY { 1 } else { 0 });
                }

                // Integers stay exact; one real makes the whole fold real, as in
                // the prototype, where every number is a double.
                let first = number_of(arena, id, args[0])?;
                if id == SUBTRACT && args.len() == 1 {
                    return match first {
                        Num::Int(value) => arena.integer(value.checked_neg().ok_or(fail(OVERFLOW))?),
                        Num::Real(value) => number(arena, -value),
                    };
                }

                let mut real_total = match first {
                    Num::Real(value) => Some(value),
                    Num::Int(_) => None,
                };
                let mut int_total = match first {
                    Num::Int(value) => value,
                    Num::Real(_) => 0,
                };

                for arg in &args[1..] {
                    let next = number_of(arena, id, *arg)?;
                    let total = match real_total {
                        None => match next {
                            Num::Int(value) => {
                                int_total = if id == ADD {
                                    int_total.checked_add(value).ok_or(fail(OVERFLOW))?
                                } else if id == SUBTRACT {
                                    int_total.checked_sub(value).ok_or(fail(OVERFLOW))?
                                } else {
                                    int_total.checked_mul(value).ok_or(fail(OVERFLOW))?
                                };
                                continue;
                            }
                            Num::Real(_) => int_total as f64,
                        },
                        Some(total) => total,
                    };
                    let value = next.real();
                    real_total = Some(if id == ADD {
                        total + value
                    } else if id == SUBTRACT {
                        total - value
                    } else {
                        total * value
                    });
                }

                match real_total {
                    Some(total) => number(arena, total),
                    None => arena.integer(int_total),
                }
            }

            DIVIDE => {
                // True division: `/` is a fold over reals, so the answer is a
                // real unless it is whole, and a zero divisor is the one error.
                let mut total = number_of(arena, id, args[0])?.real();
                if args.len() == 1 {
                    if total == 0.0 {
                        return Err(fail(b"division by zero"));
                    }
                    return number(arena, 1.0 / total);
                }
                for arg in &args[1..] {
                    let divisor = number_of(arena, id, *arg)?.real();
                    if divisor == 0.0 {
                        return Err(fail(b"division by zero"));
                    }
                    total /= divisor;
                }
                number(arena, total)
            }

            QUOTIENT | REMAINDER | MODULO => {
                let dividend = number_of(arena, id, args[0])?.real();
                let divisor = number_of(arena, id, args[1])?.real();
                if divisor == 0.0 {
                    return Err(named_failure(id, b"division by zero"));
                }

                // `quotient` truncates toward zero and `remainder` takes its
                // sign from the dividend, which is JavaScript's `%` on doubles;
                // `modulo` takes the divisor's sign.
                let quotient = truncate(dividend / divisor);
                let rest = dividend - quotient * divisor;
                let value = match id {
                    QUOTIENT => quotient,
                    REMAINDER => rest,
                    _ => {
                        if rest != 0.0 && (rest < 0.0) != (divisor < 0.0) {
                            rest + divisor
                        } else {
                            rest
                        }
                    }
                };
                number(arena, value)
            }

            ABS => match number_of(arena, id, args[0])? {
                Num::Int(value) => arena.integer(value.checked_abs().ok_or(fail(OVERFLOW))?),
                Num::Real(value) => number(arena, value.abs()),
            },

            MINIMUM | MAXIMUM => {
                let mut best = number_of(arena, id, args[0])?;
                for arg in &args[1..] {
                    let value = number_of(arena, id, *arg)?;
                    best = match (best, value) {
                        (Num::Int(before), Num::Int(after)) => Num::Int(
                            if (id == MINIMUM && after < before) || (id == MAXIMUM && after > before)
                            {
                                after
                            } else {
                                before
                            },
                        ),
                        (before, after) => {
                            let before = before.real();
                            let after = after.real();
                            Num::Real(
                                if (id == MINIMUM && after < before)
                                    || (id == MAXIMUM && after > before)
                                {
                                    after
                                } else {
                                    before
                                },
                            )
                        }
                    };
                }
                match best {
                    Num::Int(value) => arena.integer(value),
                    Num::Real(value) => number(arena, value),
                }
            }

            NUMERIC_EQUAL | LESS | GREATER | LESS_EQUAL | GREATER_EQUAL => {
                let mut before = number_of(arena, id, args[0])?.real();
                for arg in &args[1..] {
                    let after = number_of(arena, id, *arg)?.real();
                    let holds = match id {
                        NUMERIC_EQUAL => before == after,
                        LESS => before < after,
                        GREATER => before > after,
                        LESS_EQUAL => before <= after,
                        _ => before >= after,
                    };
                    if !holds {
                        return arena.boolean(false);
                    }
                    before = after;
                }
                arena.boolean(true)
            }

            ZERO => arena.boolean(number_of(arena, id, args[0])?.real() == 0.0),
            EVEN => arena.boolean(whole_of(arena, id, args[0])? % 2 == 0),
            ODD => arena.boolean(whole_of(arena, id, args[0])?.rem_euclid(2) == 1),
            NOT => {
                let truth = self.truthy(arena, args[0])?;
                arena.boolean(!truth)
            }

            CONS_CELL => {
                let tail = arena.get(args[1])?;
                if tail.tag != NIL && tail.tag != CONS {
                    return Err(fail(BAD_FORM));
                }
                arena.cons(args[0], args[1])
            }

            CAR => {
                let slot = arena.get(args[0])?;
                if slot.tag == NIL {
                    return Err(fail(b"car: empty list"));
                }
                if slot.tag != CONS {
                    return Err(fail_about(b"car: not a list: ", arena, args[0]));
                }
                Ok(slot.head)
            }

            CDR => {
                let slot = arena.get(args[0])?;
                if slot.tag == NIL {
                    return Err(fail(b"cdr: empty list"));
                }
                if slot.tag != CONS {
                    return Err(fail_about(b"cdr: not a list: ", arena, args[0]));
                }
                Ok(slot.tail)
            }

            LIST => list_items(arena, args),

            LENGTH => {
                let mut count: i64 = 0;
                let mut cursor = args[0];
                loop {
                    let slot = arena.get(cursor)?;
                    match slot.tag {
                        CONS => {
                            count += 1;
                            cursor = slot.tail;
                        }
                        NIL => return arena.integer(count),
                        _ => return Err(fail(BAD_FORM)),
                    }
                }
            }

            APPEND => {
                let mut items = [0u32; MAX_FORM * 4];
                let mut count = 0usize;
                for arg in args {
                    let slot = arena.get(*arg)?;
                    if slot.tag != NIL && slot.tag != CONS {
                        return Err(fail(BAD_FORM));
                    }
                    let mut cursor = *arg;
                    loop {
                        let cell = arena.get(cursor)?;
                        if cell.tag == NIL {
                            break;
                        }
                        if count >= items.len() {
                            return Err(ERR_FULL);
                        }
                        items[count] = cell.head;
                        count += 1;
                        cursor = cell.tail;
                    }
                }
                list_items(arena, &items[..count])
            }

            REVERSE => {
                let mut tail = arena.nil()?;
                let mut cursor = args[0];
                loop {
                    let cell = arena.get(cursor)?;
                    match cell.tag {
                        NIL => return Ok(tail),
                        CONS => {
                            tail = arena.cons(cell.head, tail)?;
                            cursor = cell.tail;
                        }
                        _ => return Err(fail(BAD_FORM)),
                    }
                }
            }

            LIST_REF => {
                let mut cursor = args[0];
                let mut index = whole_of(arena, id, args[1])?;
                let asked = index;
                if index < 0 {
                    return Err(range_failure(LIST_REF, asked));
                }
                loop {
                    let cell = arena.get(cursor)?;
                    if cell.tag == NIL {
                        return Err(range_failure(LIST_REF, asked));
                    }
                    if cell.tag != CONS {
                        return Err(fail_about(b"list-ref: not a list: ", arena, args[0]));
                    }
                    if index == 0 {
                        return Ok(cell.head);
                    }
                    index -= 1;
                    cursor = cell.tail;
                }
            }

            NULL => {
                let slot = arena.get(args[0])?;
                arena.boolean(slot.tag == NIL)
            }

            PAIR => {
                let slot = arena.get(args[0])?;
                arena.boolean(slot.tag == CONS)
            }

            LIST_P => {
                let mut cursor = args[0];
                loop {
                    let slot = arena.get(cursor)?;
                    match slot.tag {
                        CONS => cursor = slot.tail,
                        NIL => return arena.boolean(true),
                        _ => return arena.boolean(false),
                    }
                }
            }

            EQ => arena.boolean(self.same(arena, args[0], args[1])?),

            EQUAL => arena.boolean(self.equal(arena, args[0], args[1], 0)?),

            NUMBER_P => {
                let slot = arena.get(args[0])?;
                arena.boolean(slot.tag == INT || slot.tag == REAL)
            }
            SYMBOL_P => arena.boolean(arena.get(args[0])?.tag == SYMBOL),
            BOOLEAN_P => arena.boolean(arena.get(args[0])?.tag == BOOL),
            STRING_P => arena.boolean(arena.get(args[0])?.tag == TEXT),
            CHAR_P => arena.boolean(arena.get(args[0])?.tag == CHAR),
            PROCEDURE_P => arena.boolean(arena.get(args[0])?.tag == PROCEDURE),

            STRING_APPEND => {
                let mut buffer = [0u8; STRING_CAPACITY];
                let mut length = 0usize;
                for arg in args {
                    let bytes = text_of(arena, id, *arg)?;
                    append(&mut buffer, &mut length, bytes)?;
                }
                arena.text(&buffer[..length], TEXT)
            }

            STRING_LENGTH => {
                let bytes = text_of(arena, id, args[0])?;
                arena.integer(point_count(bytes) as i64)
            }

            SUBSTRING => {
                // The range is counted in characters, as the prototype counts
                // them, so a string of two-byte characters slices by halves.
                let bytes = text_of(arena, id, args[0])?;
                let count = point_count(bytes) as i64;
                let start = whole_of(arena, id, args[1])?;
                let end = match args.get(2) {
                    Some(arg) => whole_of(arena, id, *arg)?,
                    None => count,
                };
                if start < 0 || end < start || end > count {
                    return Err(range_words_failure(SUBSTRING, start, end));
                }
                let from = byte_offset(bytes, start as usize);
                let to = byte_offset(bytes, end as usize);
                arena.text(&bytes[from..to], TEXT)
            }

            STRING_UPCASE | STRING_DOWNCASE => {
                let bytes = text_of(arena, id, args[0])?;
                if bytes.len() > STRING_CAPACITY {
                    return Err(ERR_FULL);
                }
                let mut buffer = [0u8; STRING_CAPACITY];
                for (index, byte) in bytes.iter().enumerate() {
                    buffer[index] = if id == STRING_UPCASE {
                        byte.to_ascii_uppercase()
                    } else {
                        byte.to_ascii_lowercase()
                    };
                }
                arena.text(&buffer[..bytes.len()], TEXT)
            }

            STRING_SPLIT => {
                let bytes = text_of(arena, id, args[0])?;
                let mut items = [0u32; MAX_FORM];
                let mut count = 0usize;

                if args.len() == 1 {
                    // Whitespace runs, with the empty pieces dropped.
                    let mut at = 0usize;
                    while at < bytes.len() {
                        while at < bytes.len() && is_space(bytes[at]) {
                            at += 1;
                        }
                        if at >= bytes.len() {
                            break;
                        }
                        let start = at;
                        while at < bytes.len() && !is_space(bytes[at]) {
                            at += 1;
                        }
                        if count >= items.len() {
                            return Err(ERR_FULL);
                        }
                        items[count] = arena.text(&bytes[start..at], TEXT)?;
                        count += 1;
                    }
                } else {
                    let separator_slot = arena.get(args[1])?;
                    let mut single = [0u8; 4];
                    let width = encode_point(separator_slot.value as u32, &mut single);
                    let separator: &[u8] = match separator_slot.tag {
                        CHAR => &single[..width],
                        TEXT => arena.bytes_of(separator_slot)?,
                        _ => return Err(fail(BAD_FORM)),
                    };

                    if separator.is_empty() {
                        // An empty separator cuts between characters.
                        let mut at = 0usize;
                        while at < bytes.len() {
                            let (_, width) = decode_point(&bytes[at..]);
                            if count >= items.len() {
                                return Err(ERR_FULL);
                            }
                            items[count] = arena.text(&bytes[at..at + width], TEXT)?;
                            count += 1;
                            at += width;
                        }
                    } else {
                        let mut start = 0usize;
                        let mut at = 0usize;
                        while at + separator.len() <= bytes.len() {
                            if &bytes[at..at + separator.len()] == separator {
                                if count >= items.len() {
                                    return Err(ERR_FULL);
                                }
                                items[count] = arena.text(&bytes[start..at], TEXT)?;
                                count += 1;
                                at += separator.len();
                                start = at;
                            } else {
                                at += 1;
                            }
                        }
                        if count >= items.len() {
                            return Err(ERR_FULL);
                        }
                        items[count] = arena.text(&bytes[start..], TEXT)?;
                        count += 1;
                    }
                }

                list_items(arena, &items[..count])
            }

            STRING_JOIN => {
                let separator: &[u8] = match args.get(1) {
                    Some(arg) => text_of(arena, id, *arg)?,
                    None => b"",
                };
                let mut buffer = [0u8; STRING_CAPACITY];
                let mut length = 0usize;
                let mut cursor = args[0];
                let mut first = true;
                loop {
                    let cell = arena.get(cursor)?;
                    if cell.tag == NIL {
                        break;
                    }
                    if cell.tag != CONS {
                        return Err(fail(BAD_FORM));
                    }
                    if !first {
                        append(&mut buffer, &mut length, separator)?;
                    }
                    let part = text_of(arena, id, cell.head)?;
                    append(&mut buffer, &mut length, part)?;
                    first = false;
                    cursor = cell.tail;
                }
                arena.text(&buffer[..length], TEXT)
            }

            STRING_TO_NUMBER => {
                let raw = trim(text_of(arena, id, args[0])?);
                if raw.is_empty() {
                    return arena.boolean(false);
                }
                if let Some(value) = integer_of(raw) {
                    return arena.integer(value);
                }
                match real_of(raw) {
                    Ok(Some(value)) => number(arena, value),
                    _ => arena.boolean(false),
                }
            }

            NUMBER_TO_STRING => {
                let value = number_of(arena, id, args[0])?;
                let mut buffer = [0u8; 32];
                let length = format_number(value, &mut buffer)?;
                arena.text(&buffer[..length], TEXT)
            }

            STRING_REF => {
                let bytes = text_of(arena, id, args[0])?;
                let index = whole_of(arena, id, args[1])?;
                let point = if index < 0 {
                    None
                } else {
                    point_at(bytes, index as usize)
                };
                match point {
                    Some((code, _)) => arena.character(code),
                    None => Err(range_failure(STRING_REF, index)),
                }
            }

            STRING_TO_SYMBOL => {
                let bytes = text_of(arena, id, args[0])?;
                arena.text(bytes, SYMBOL)
            }

            SYMBOL_TO_STRING => {
                let slot = arena.get(args[0])?;
                if slot.tag != SYMBOL {
                    return Err(fail(BAD_FORM));
                }
                let bytes = arena.bytes_of(slot)?;
                arena.text(bytes, TEXT)
            }

            STRING_FROM_CHARS => {
                // Characters string together into a string, as `string` does.

                let mut buffer = [0u8; STRING_CAPACITY];
                let mut length = 0usize;
                for arg in args {
                    let slot = arena.get(*arg)?;
                    if slot.tag != CHAR {
                        return Err(named_about(id, b"not a character: ", arena, *arg));
                    }
                    let mut encoded = [0u8; 4];
                    let width = encode_point(slot.value as u32, &mut encoded);
                    append(&mut buffer, &mut length, &encoded[..width])?;
                }
                arena.text(&buffer[..length], TEXT)
            }

            OPEN_FILE => {
                let address = stage_path(arena, id, args[0])?;
                let flags = whole_of(arena, id, args[1])? as i32;
                let fd = crate::file(SYS_OPEN, address as i32, flags, 0, 0);
                if fd < 0 {
                    errno_value(arena, fd)
                } else {
                    arena.integer(i64::from(fd))
                }
            }

            CLOSE_FILE => {
                let fd = whole_of(arena, id, args[0])? as i32;
                let status = crate::file(SYS_CLOSE, fd, 0, 0, 0);
                if status < 0 {
                    errno_value(arena, status)
                } else {
                    arena.boolean(true)
                }
            }

            READ_FILE => {
                let fd = whole_of(arena, id, args[0])? as i32;
                let wanted = whole_of(arena, id, args[1])?;
                if wanted < 0 {
                    return Err(named_failure(id, b"a negative count"));
                }
                let capacity = STAGE_CAPACITY.min(wanted as usize);
                let buffer = intake();
                let count = crate::file(SYS_READ, fd, buffer.as_ptr() as i32, capacity as i32, 0);
                if count < 0 {
                    errno_value(arena, count)
                } else {
                    arena.text(&buffer[..count as usize], TEXT)
                }
            }

            WRITE_FILE => {
                let fd = whole_of(arena, id, args[0])? as i32;
                let bytes = text_of(arena, id, args[1])?;
                if bytes.is_empty() {
                    return arena.integer(0);
                }
                if bytes.len() > STAGE_CAPACITY {
                    return Err(named_failure(id, b"more than one call moves"));
                }
                let buffer = stage();
                let mut index = 0usize;
                while index < bytes.len() {
                    buffer[index] = bytes[index];
                    index += 1;
                }
                let count = crate::file(
                    SYS_WRITE_FILE,
                    fd,
                    buffer.as_ptr() as i32,
                    bytes.len() as i32,
                    0,
                );
                if count < 0 {
                    errno_value(arena, count)
                } else {
                    arena.integer(i64::from(count))
                }
            }

            SCAN_DIRECTORY => {
                let fd = whole_of(arena, id, args[0])? as i32;
                let index = whole_of(arena, id, args[1])?;
                if index < 0 {
                    return Err(named_failure(id, b"a negative index"));
                }
                let buffer = intake();
                let count = crate::file(
                    SYS_SCAN,
                    fd,
                    index as i32,
                    buffer.as_ptr() as i32,
                    STAGE_CAPACITY as i32,
                );
                if count < 0 {
                    errno_value(arena, count)
                } else {
                    arena.text(&buffer[..count as usize], TEXT)
                }
            }

            UNLINK => {
                let address = stage_path(arena, id, args[0])?;
                let status = crate::file(SYS_UNLINK, address as i32, 0, 0, 0);
                if status < 0 {
                    errno_value(arena, status)
                } else {
                    arena.boolean(true)
                }
            }

            LOAD => {
                // A script runs in the session's own frame, so what it defines is a
                // name the prompt still has when it returns. The heap takes exactly
                // as much as the file is, which is what lets a large script load at
                // all — and what makes one grow the heap a host then has to read
                // through views made after the growth.
                let address = stage_path(arena, id, args[0])?;
                let fd = file_now(SYS_OPEN, address as i32, OPEN_READ, 0, 0)?;
                if fd < 0 {
                    return errno_value(arena, fd);
                }

                // A seek to the end answers the size, and a seek back hands the
                // file over from its first byte again.
                let size = file_now(SYS_SEEK, fd, 0, SEEK_END, 0)?;

                if size >= 0 {
                    if size > LOAD_LIMIT {
                        crate::file(SYS_CLOSE, fd, 0, 0, 0);
                        return Err(named_failure(id, b"that file is too big to load"));
                    }

                    let Some(base) = crate::heap_alloc((size as u32).max(1)) else {
                        crate::file(SYS_CLOSE, fd, 0, 0, 0);
                        return Err(exhausted());
                    };
                    let rewound = file_now(SYS_SEEK, fd, 0, SEEK_START, 0)?;
                    if rewound < 0 {
                        crate::file(SYS_CLOSE, fd, 0, 0, 0);
                        return errno_value(arena, rewound);
                    }

                    let mut total = 0u32;
                    while total < size as u32 {
                        let count = file_now(
                            SYS_READ,
                            fd,
                            (base as usize + total as usize) as i32,
                            size - total as i32,
                            0,
                        )?;
                        if count < 0 {
                            crate::file(SYS_CLOSE, fd, 0, 0, 0);
                            return errno_value(arena, count);
                        }
                        if count == 0 {
                            break;
                        }
                        total += count as u32;
                    }
                    file_now(SYS_CLOSE, fd, 0, 0, 0)?;

                    // The text is in the heap now, which is the copy an image
                    // carries: a restored session can put the script back.
                    crate::record_script_path(address, base, total);
                    self.load_forms(arena, base, total as usize)?;
                    return arena.boolean(true);
                }

                // A provider that keeps no offset — a stream, a device — refuses
                // the probe, so the file is read forward instead: a block that
                // doubles as it fills, with the same limit at the end of it.
                let mut capacity = LOAD_CHUNK;
                let Some(mut base) = crate::heap_alloc(capacity) else {
                    crate::file(SYS_CLOSE, fd, 0, 0, 0);
                    return Err(exhausted());
                };
                let mut total = 0u32;
                loop {
                    let room = capacity - total;
                    if room > 0 {
                        let count = file_now(
                            SYS_READ,
                            fd,
                            (base as usize + total as usize) as i32,
                            room as i32,
                            0,
                        )?;
                        if count < 0 {
                            crate::file(SYS_CLOSE, fd, 0, 0, 0);
                            return errno_value(arena, count);
                        }
                        if count == 0 {
                            break;
                        }
                        total += count as u32;
                        continue;
                    }

                    // Full. At the limit, one more byte tells a file that ended
                    // exactly there from one that goes on.
                    if capacity >= LOAD_LIMIT as u32 {
                        let mut probe = [0u8; 1];
                        let count = file_now(SYS_READ, fd, probe.as_mut_ptr() as i32, 1, 0)?;
                        if count <= 0 {
                            break;
                        }
                        crate::file(SYS_CLOSE, fd, 0, 0, 0);
                        return Err(named_failure(id, b"that file is too big to load"));
                    }

                    let next = (capacity * 2).min(LOAD_LIMIT as u32);
                    let Some(moved) = crate::heap_alloc(next) else {
                        crate::file(SYS_CLOSE, fd, 0, 0, 0);
                        return Err(exhausted());
                    };
                    unsafe {
                        core::ptr::copy_nonoverlapping(
                            base as usize as *const u8,
                            moved as usize as *mut u8,
                            total as usize,
                        );
                    }
                    base = moved;
                    capacity = next;
                }
                file_now(SYS_CLOSE, fd, 0, 0, 0)?;

                // The block that doubled as it filled is where the text ended up.
                crate::record_script_path(address, base, total);
                self.load_forms(arena, base, total as usize)?;
                arena.boolean(true)
            }

            CHANGE_DIR => {
                // The probe is the shell's `cd`: resolve the path, open it, list
                // it, close it. A file answers not-a-directory to the listing, and
                // the directory stays where it was.
                let bytes = text_of(arena, id, args[0])?;
                let mut path = [0u8; PATH_LIMIT];
                let length = resolve_path(bytes, &mut path)?;

                let buffer = stage();
                let mut at = 0usize;
                while at < length {
                    buffer[at] = path[at];
                    at += 1;
                }
                buffer[length] = 0;

                let fd = file_now(SYS_OPEN, buffer.as_ptr() as i32, OPEN_READ, 0, 0)?;
                if fd < 0 {
                    return errno_value(arena, fd);
                }
                let mut one = [0u8; 1];
                let scanned = file_now(SYS_SCAN, fd, 0, one.as_mut_ptr() as i32, 1)?;
                let status = file_now(SYS_CLOSE, fd, 0, 0, 0)?;
                if scanned < 0 {
                    return errno_value(arena, scanned);
                }
                if status < 0 {
                    return errno_value(arena, status);
                }

                let current = files();
                current.cwd_len = length;
                let mut at = 0usize;
                while at < length {
                    current.cwd[at] = path[at];
                    at += 1;
                }
                arena.text(&path[..length], TEXT)
            }

            CWD => {
                let current = files();
                let length = current.cwd_len;
                let mut buffer = [0u8; PATH_LIMIT];
                let mut at = 0usize;
                while at < length {
                    buffer[at] = current.cwd[at];
                    at += 1;
                }
                arena.text(&buffer[..length], TEXT)
            }

            PWD => {
                // A command, not a value: it prints the directory and leaves the
                // prompt's quiet list to keep the empty list off the screen.
                let current = files();
                let mut writer = Writer::onto(Target::Output, stdout_length());
                writer.text(&current.cwd[..current.cwd_len])?;
                writer.put(b'\n')?;
                set_stdout_length(writer.at());
                arena.nil()
            }

            CURRENT_OUTPUT => {
                let current = files();
                arena.integer(i64::from(current.output))
            }

            SET_OUTPUT => {
                let next = whole_of(arena, id, args[0])? as i32;
                let current = files();
                let previous = current.output;
                current.output = next;
                arena.integer(i64::from(previous))
            }

            ERRNO_P => {
                let hit = is_errno(arena, args[0]);
                arena.boolean(hit)
            }

            ERRNO_SYMBOL => {
                let slot = arena.get(args[0])?;
                if !is_errno(arena, args[0]) {
                    return Err(named_failure(id, b"not an errno"));
                }
                let rest = arena.get(slot.tail)?;
                Ok(rest.head)
            }

            ERROR_RAISE => {
                // `(error a b)` raises the arguments as a message, worded the way
                // `display` words them.
                let mut writer = Writer::onto(Target::Failure, 0);
                let mut first = true;
                for arg in args {
                    if !first {
                        let _ = writer.put(b' ');
                    }
                    let _ = writer.display_value(arena, *arg);
                    first = false;
                }
                set_failure_length(writer.at());
                Err(ERR_EVAL)
            }

            ERROR_MESSAGE => {
                let slot = arena.get(args[0])?;
                if slot.tag != ERROR {
                    return Err(fail(BAD_FORM));
                }
                Ok(slot.head)
            }

            DISPLAY | WRITE => {
                // One call is one line: what the form printed, then a newline.
                let mut writer = Writer::onto(Target::Output, stdout_length());
                let outcome = if id == DISPLAY {
                    writer.display_value(arena, args[0])
                } else {
                    writer.value(arena, args[0])
                };
                outcome?;
                writer.put(b'\n')?;
                set_stdout_length(writer.at());
                arena.nil()
            }

            NEWLINE => {
                let mut writer = Writer::onto(Target::Output, stdout_length());
                writer.put(b'\n')?;
                set_stdout_length(writer.at());
                arena.nil()
            }

            _ => Err(fail(BAD_FORM)),
        }
    }

    /// Identity, as `eq?` means it: symbols by name, numbers by value, and a
    /// value is the same as itself.
    ///
    /// @param arena where the values live
    /// @param left one value
    /// @param right the other
    /// @returns whether they are the same
    fn same(&self, arena: &Arena, left: u32, right: u32) -> Result<bool, i32> {
        let a = arena.get(left)?;
        let b = arena.get(right)?;
        if let (Some(left), Some(right)) = (real_value(a), real_value(b)) {
            return Ok(left == right);
        }
        Ok(match (a.tag, b.tag) {
            (NIL, NIL) => true,
            (BOOL, BOOL) | (CHAR, CHAR) => a.value == b.value,
            (SYMBOL, SYMBOL) => arena.bytes_of(a)? == arena.bytes_of(b)?,
            (PROCEDURE, PROCEDURE) => left == right,
            _ => left == right,
        })
    }

    /// Structural equality, as `equal?` means it.
    ///
    /// @param arena where the values live
    /// @param left one value
    /// @param right the other
    /// @param depth how many lists deep it sits
    /// @returns whether they are equal
    fn equal(&self, arena: &Arena, left: u32, right: u32, depth: u32) -> Result<bool, i32> {
        if depth > MAX_DEPTH {
            return Err(fail(BAD_FORM));
        }
        let a = arena.get(left)?;
        let b = arena.get(right)?;
        if let (Some(left), Some(right)) = (real_value(a), real_value(b)) {
            return Ok(left == right);
        }
        if a.tag != b.tag {
            return Ok(false);
        }
        match a.tag {
            NIL => Ok(true),
            BOOL | CHAR => Ok(a.value == b.value),
            SYMBOL | TEXT => Ok(arena.bytes_of(a)? == arena.bytes_of(b)?),
            CONS => {
                if !self.equal(arena, a.head, b.head, depth + 1)? {
                    return Ok(false);
                }
                self.equal(arena, a.tail, b.tail, depth + 1)
            }
            _ => Ok(left == right),
        }
    }

    /// Print a value: a procedure the way `repr()` prints one, everything else
    /// through the reader's printer.
    ///
    /// @param writer where the text goes
    /// @param arena where the value lives
    /// @param value the value to print
    /// @returns `Ok`, or an error
    fn print(&self, writer: &mut Writer, arena: &Arena, value: u32) -> Result<(), i32> {
        let slot = arena.get(value)?;
        if slot.tag == ERROR {
            let message = arena.get(slot.head)?;
            writer.text(b"#<error ")?;
            writer.text(arena.bytes_of(message)?)?;
            return writer.put(b'>');
        }
        if slot.tag != PROCEDURE {
            return writer.value(arena, value);
        }
        let name = arena.get(slot.length)?;
        writer.text(b"#<procedure ")?;
        writer.text(arena.bytes_of(name)?)?;
        writer.put(b'>')
    }
}

/// The evaluator's one error code, distinct from the reader's `ERR_READ` only in
/// meaning: a form that cannot be evaluated.
pub const ERR_EVAL: i32 = -1;

/// The code a file call that is still in flight leaves behind: the form cannot
/// continue, but nothing failed, so `guard` must not catch it and the prompt must
/// not print it. Distinct from `ERR_READ` (-1) and `ERR_FULL` (-2).
pub const ERR_WAIT: i32 = -3;

/// @param name a form's head
/// @returns whether the evaluator treats it as a special form
fn is_special(name: &[u8]) -> bool {
    matches!(
        name,
        b"quote"
            | b"quasiquote"
            | b"do"
            | b"guard"
            | b"if"
            | b"define"
            | b"set!"
            | b"lambda"
            | b"let"
            | b"let*"
            | b"begin"
            | b"and"
            | b"or"
            | b"when"
            | b"unless"
            | b"cond"
    )
}

/// The fewest and most arguments a primitive accepts.
///
/// @param id the primitive's number
/// @returns the bounds, `u8::MAX` standing for "any number"
fn arity(id: i64) -> Result<(u8, u8), i32> {
    const ANY: u8 = u8::MAX;
    match id {
        ADD | LIST | APPEND | STRING_APPEND | STRING_FROM_CHARS => Ok((0, ANY)),
        MULTIPLY => Ok((0, ANY)),
        SUBTRACT | DIVIDE | MINIMUM | MAXIMUM => Ok((1, ANY)),
        NUMERIC_EQUAL | LESS | GREATER | LESS_EQUAL | GREATER_EQUAL => Ok((1, ANY)),
        QUOTIENT | REMAINDER | MODULO | CONS_CELL | LIST_REF | EQ | EQUAL | STRING_REF => Ok((2, 2)),
        STRING_JOIN | STRING_SPLIT => Ok((1, 2)),
        ERROR_RAISE => Ok((1, ANY)),
        ERROR_MESSAGE | DISPLAY | WRITE => Ok((1, 1)),
        NEWLINE => Ok((0, 0)),
        OPEN_FILE | READ_FILE | WRITE_FILE | SCAN_DIRECTORY => Ok((2, 2)),
        CLOSE_FILE | LOAD | SET_OUTPUT | ERRNO_P | ERRNO_SYMBOL | UNLINK => Ok((1, 1)),
        CURRENT_OUTPUT | CWD | PWD => Ok((0, 0)),
        CHANGE_DIR => Ok((1, 1)),
        SUBSTRING => Ok((2, 3)),
        ABS | ZERO | EVEN | ODD | NOT | CAR | CDR | LENGTH | REVERSE | NULL | PAIR | LIST_P
        | NUMBER_P | SYMBOL_P | BOOLEAN_P | STRING_P | CHAR_P | PROCEDURE_P | STRING_LENGTH
        | STRING_UPCASE | STRING_DOWNCASE | STRING_TO_NUMBER | NUMBER_TO_STRING
        | STRING_TO_SYMBOL | SYMBOL_TO_STRING => Ok((1, 1)),
        _ => Err(fail(BAD_FORM)),
    }
}

/// Collect a proper list's elements into a slice.
///
/// @param arena where the list lives
/// @param items the elements
/// @returns the list
fn list_items(arena: &mut Arena, items: &[u32]) -> Result<u32, i32> {
    let mut tail = arena.nil()?;
    let mut at = items.len();
    while at > 0 {
        at -= 1;
        tail = arena.cons(items[at], tail)?;
    }
    Ok(tail)
}

/// Walk a proper list into a fixed array.
///
/// @param arena where the list lives
/// @param list the first cell
/// @param items where the elements go
/// @returns how many there were
fn form_items(arena: &Arena, list: u32, items: &mut [u32; MAX_FORM]) -> Result<usize, i32> {
    list_into(arena, list, items)
}

/// Walk a proper list into any fixed array, which is how a template gets more
/// room than a form does.
///
/// @param arena where the list lives
/// @param list the first cell
/// @param items where the elements go
/// @returns how many there were
fn list_into<const N: usize>(arena: &Arena, list: u32, items: &mut [u32; N]) -> Result<usize, i32> {
    let mut count = 0usize;
    let mut cursor = list;
    loop {
        let slot = arena.get(cursor)?;
        match slot.tag {
            CONS => {
                if count >= N {
                    return Err(ERR_FULL);
                }
                items[count] = slot.head;
                count += 1;
                cursor = slot.tail;
            }
            NIL => return Ok(count),
            _ => return Err(fail(BAD_FORM)),
        }
    }
}

/// `(head value)`: a two-element list, which is what quoting sugar stands for.
///
/// @param arena where the list is built
/// @param head the first element's slot
/// @param value the second element's slot
/// @returns the list's first cell
fn wrap(arena: &mut Arena, head: u32, value: u32) -> Result<u32, i32> {
    let tail = arena.nil()?;
    let rest = arena.cons(value, tail)?;
    arena.cons(head, rest)
}

/// @param arena where the value lives
/// @param value the value to test
/// @param name the name it must have
/// @returns whether it is the symbol with that name
fn symbol_is(arena: &Arena, value: u32, name: &[u8]) -> Result<bool, i32> {
    let slot = arena.get(value)?;
    Ok(slot.tag == SYMBOL && arena.bytes_of(slot)? == name)
}

/// @param arena where the value lives
/// @param id the primitive asking, for the message
/// @param value the value to read
/// @returns a string's bytes, or a failure when it is not a string
fn text_of(arena: &Arena, id: i64, value: u32) -> Result<&'static [u8], i32> {
    let slot = arena.get(value)?;
    if slot.tag != TEXT {
        return Err(named_about(id, b"not a string: ", arena, value));
    }
    arena.bytes_of(slot)
}

/// Append bytes to a fixed buffer.
///
/// @param buffer where the bytes go
/// @param length how many are already there, and where the new count lands
/// @param bytes the bytes to add
/// @returns `Ok`, or `ERR_FULL` when they do not fit
fn append(buffer: &mut [u8], length: &mut usize, bytes: &[u8]) -> Result<(), i32> {
    if *length + bytes.len() > buffer.len() {
        return Err(ERR_FULL);
    }
    buffer[*length..*length + bytes.len()].copy_from_slice(bytes);
    *length += bytes.len();
    Ok(())
}

/// @param bytes a string's bytes
/// @returns them without leading or trailing ASCII whitespace
fn trim(bytes: &[u8]) -> &[u8] {
    let mut start = 0usize;
    let mut end = bytes.len();
    while start < end && bytes[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[start..end]
}

/// @param byte a string's byte
/// @returns whether it separates words
fn is_space(byte: u8) -> bool {
    matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | 0x0c)
}

/// A byte buffer, as the sink `core::fmt` writes a number into.
struct SliceSink<'a> {
    buffer: &'a mut [u8],
    length: usize,
}

impl core::fmt::Write for SliceSink<'_> {
    /// @param text the formatted text
    /// @returns `Ok`, or an error when the buffer is full
    fn write_str(&mut self, text: &str) -> core::fmt::Result {
        append(self.buffer, &mut self.length, text.as_bytes()).map_err(|_| core::fmt::Error)
    }
}

/// Print a number into a buffer the way the printer prints it, which is what
/// `number->string` answers with.
///
/// @param value the number to print
/// @param buffer where its text goes
/// @returns how many bytes it took
fn format_number(value: Num, buffer: &mut [u8]) -> Result<usize, i32> {
    let mut sink = SliceSink { buffer, length: 0 };
    let outcome = match value {
        Num::Int(integer) => core::fmt::write(&mut sink, format_args!("{}", integer)),
        Num::Real(real) => {
            // `String(n)` is what the prototype's `number->string` answers, and
            // for an infinity that is not what `repr()` writes. A NaN never
            // reaches here: `number_of` refuses one.
            if real.is_infinite() {
                core::fmt::write(
                    &mut sink,
                    format_args!("{}", if real > 0.0 { "Infinity" } else { "-Infinity" }),
                )
            } else if real == 0.0 {
                core::fmt::write(&mut sink, format_args!("0"))
            } else {
                core::fmt::write(&mut sink, format_args!("{}", real))
            }
        }
    };
    match outcome {
        Ok(()) => Ok(sink.length),
        Err(_) => Err(ERR_FULL),
    }
}

/// A number, kept apart so integers stay exact and reals stay reals.
#[derive(Clone, Copy)]
enum Num {
    Int(i64),
    Real(f64),
}

impl Num {
    /// @returns the number as a real, which is what a fold or a comparison uses
    fn real(self) -> f64 {
        match self {
            Num::Int(value) => value as f64,
            Num::Real(value) => value,
        }
    }
}

/// @param slot a value's slot
/// @returns the number it holds, or `None` when it holds something else
fn real_value(slot: Slot) -> Option<f64> {
    match slot.tag {
        INT => Some(slot.value as f64),
        REAL => Some(f64::from_bits(slot.value as u64)),
        _ => None,
    }
}

/// A value that has to be a number.
///
/// @param arena where the value lives
/// @param id the primitive asking, for the message
/// @param value the value to read
/// A NaN is not a number a primitive takes, though a fold can make one: the
/// prototype's `num` refuses it and prints it, which is how `+nan.0` reaches a
/// message while `(* 1e999 0)` still answers one.
///
/// @returns the number, or a failure naming the primitive when it is something else
fn number_of(arena: &Arena, id: i64, value: u32) -> Result<Num, i32> {
    let slot = arena.get(value)?;
    match slot.tag {
        INT => Ok(Num::Int(slot.value)),
        REAL => {
            let real = f64::from_bits(slot.value as u64);
            if real.is_nan() {
                return Err(named_about(id, b"not a number: ", arena, value));
            }
            Ok(Num::Real(real))
        }
        _ => Err(named_about(id, b"not a number: ", arena, value)),
    }
}

/// A value that has to be a whole number, as an index or a parity test needs.
///
/// @param arena where the value lives
/// @param id the primitive asking, for the message
/// @param value the value to read
/// @returns the number as an integer, or a failure when it is not whole
fn whole_of(arena: &Arena, id: i64, value: u32) -> Result<i64, i32> {
    match number_of(arena, id, value)? {
        Num::Int(value) => Ok(value),
        Num::Real(value) if is_whole(value) => Ok(value as i64),
        _ => Err(named_about(id, b"not a whole number: ", arena, value)),
    }
}

/// Store a real: as an integer when it is whole and exact, so `(/ 4 2)` prints
/// `2` the way the prototype prints it, and as a real when it is not — a value
/// that leaves the finite reals included, since the printer writes `+inf.0`.
///
/// @param arena where the value is built
/// @param value the real to store
/// @returns the value's slot
fn number(arena: &mut Arena, value: f64) -> Result<u32, i32> {
    if is_whole(value) {
        return arena.integer(value as i64);
    }
    arena.real(value)
}

/// The largest real an `i64` holds exactly, so what is under it can round-trip
/// through one.
const EXACT_INTEGER_LIMIT: f64 = 9_007_199_254_740_992.0;

/// @param value a real
/// @returns whether it is a whole number an `i64` holds exactly
fn is_whole(value: f64) -> bool {
    value.abs() <= EXACT_INTEGER_LIMIT && value == truncate(value)
}

/// Truncate toward zero, as `f64::trunc` would: `no_std` here has no `libm`, and
/// every value past the exact-integer limit is whole already.
///
/// @param value a real
/// @returns it without its fraction
fn truncate(value: f64) -> f64 {
    if value.abs() <= EXACT_INTEGER_LIMIT {
        (value as i64) as f64
    } else {
        value
    }
}

/// Evaluate every form in `INPUT[..length]` and print each one's value.
///
/// @param length how many bytes of source to read and evaluate
/// @returns the number of bytes printed, or a negative error code
#[no_mangle]
pub extern "C" fn wdos_eval(length: u32) -> i32 {
    if length as usize > INPUT_CAPACITY {
        return ERR_FULL;
    }

    let mut arena = Arena::new();
    let mut machine = Machine::new();
    let mut reader = Reader::open(length as usize);
    let mut writer = Writer::new();
    clear_stdout();

    let frame = match machine.root(&mut arena) {
        Ok(frame) => frame,
        Err(code) => return code,
    };

    let mut first = true;
    while !reader.at_end() {
        let form = match reader.form(&mut arena) {
            Ok(form) => form,
            Err(code) => return code,
        };
        let value = match machine.eval(&mut arena, form, frame, 0) {
            Ok(value) => value,
            Err(code) => return code,
        };
        if !first {
            if let Err(code) = writer.put(b' ') {
                return code;
            }
        }
        if let Err(code) = machine.print(&mut writer, &arena, value) {
            return code;
        }
        first = false;
    }

    writer.at() as i32
}

/// Where a path and a run of bytes wait for the syscall that reads them.
static mut STAGE: [u8; STAGE_CAPACITY] = [0; STAGE_CAPACITY];

/// Where a `read` or a `scan` puts its bytes. It is kept apart from `STAGE` on
/// purpose: a line that waits is evaluated again, and the paths and written runs
/// that run is staged with must not write over an answer the host has already
/// delivered into this buffer.
static mut INTAKE: [u8; STAGE_CAPACITY] = [0; STAGE_CAPACITY];

/// The filesystem as a program sees it: the directory relative paths resolve
/// against, and the descriptor its output goes to.
struct Files {
    cwd: [u8; PATH_LIMIT],
    cwd_len: usize,
    output: i32,
}

static mut FILES_STATE: Files = Files {
    cwd: [b'/'; PATH_LIMIT],
    cwd_len: 1,
    output: -1,
};

/// @returns the staging buffer, borrowed for the length of one call
fn stage() -> &'static mut [u8; STAGE_CAPACITY] {
    unsafe { &mut *addr_of_mut!(STAGE) }
}

/// Make one file call, and stop the evaluation when the answer is still out.
///
/// The line it belongs to is run again once the filesystem settles, and the call
/// is answered from the log then, so nothing may run on the half-answer — not
/// even the `close` a failure path would do, because the handle it names belongs
/// to the replay. This is the difference between an operation that makes several
/// file calls and one that makes a single call, which `step` unwinds on its own.
///
/// @returns the call's answer when it settled, or `ERR_WAIT`
fn file_now(number: i32, first: i32, second: i32, third: i32, fourth: i32) -> Result<i32, i32> {
    let answer = crate::file(number, first, second, third, fourth);
    if crate::waiting() {
        return Err(ERR_WAIT);
    }
    Ok(answer)
}

/// @returns the buffer a read or a scan delivers into, borrowed for one call
fn intake() -> &'static mut [u8; STAGE_CAPACITY] {
    unsafe { &mut *addr_of_mut!(INTAKE) }
}

/// @returns the filesystem's state, borrowed for the length of one call
fn files() -> &'static mut Files {
    unsafe { &mut *addr_of_mut!(FILES_STATE) }
}

/// The words a session reports when its own tables are full, so a prompt never
/// shows an `error:` with nothing after it.
///
/// @returns the failure code
fn exhausted() -> i32 {
    fail(b"out of space: this session has no room left; type reset to start over")
}

/// Give the code every failure needs words for: a full table stops a session
/// before a form can say what it wanted, so the words are said here instead of
/// leaving the prompt with an `error:` and nothing after it.
///
/// @param code what the reader or the evaluator answered
/// @returns the code, with a message behind it
fn failure_code(code: i32) -> i32 {
    match code {
        ERR_FULL => exhausted(),
        crate::reader::ERR_INCOMPLETE => fail(incomplete_message(crate::reader::incomplete_place())),
        other => other,
    }
}

/// @param place what the reader stopped in the middle of
/// @returns the words the prototype's reader uses for that place, so both prompts
///   say the same thing about the same text
fn incomplete_message(place: u8) -> &'static [u8] {
    match place {
        crate::reader::INCOMPLETE_LIST => b"missing ) at end of input",
        crate::reader::INCOMPLETE_STRING => b"unterminated string",
        crate::reader::INCOMPLETE_HASH => b"unexpected end of input after #",
        crate::reader::INCOMPLETE_CHAR => b"unexpected end of input after #\\",
        _ => b"unexpected end of input",
    }
}

/// Whether the source stops in the middle of a form, which is what a prompt asks
/// before it evaluates: another line could still finish it.
///
/// The reader builds values as it goes, so the check reads over an arena that
/// starts where the session's does and keeps nothing it made. A fault the reader
/// does find is the evaluator's to report, with the words it uses.
///
/// The source is read where the prompt keeps it, not out of `INPUT`: the prompt
/// asks before it stages the source for the evaluator.
///
/// @param address where the source starts in module memory
/// @param length how many bytes of it are there
/// @returns 1 when more source could finish the form, 0 when it is whole or faulty
pub(crate) fn incomplete_source(address: u32, length: u32) -> i32 {
    let current = session();
    let mut arena = Arena::resume(current.texts, current.slots);
    let mut reader = Reader::at_address(address, length as usize);

    while !reader.at_end() {
        match reader.form(&mut arena) {
            Ok(_) => {}
            Err(code) => {
                return if code == crate::reader::ERR_INCOMPLETE {
                    1
                } else {
                    0
                }
            }
        }
    }
    0
}

/// @param status a negative status from a syscall
/// @returns the name a program compares against, as `ERRNO` spells it
fn errno_name(status: i32) -> &'static [u8] {
    match status {
        -1 => b"pending",
        -2 => b"not-found",
        -3 => b"not-a-directory",
        -4 => b"is-a-directory",
        -5 => b"no-space",
        -6 => b"bad-handle",
        -7 => b"invalid",
        -8 => b"busy",
        _ => b"unknown",
    }
}

/// The value a failed call answers: `(errno not-found)`, never an exception, so a
/// program guards a call once and carries on.
///
/// @param arena where the value is built
/// @param status the negative status
/// @returns the list's slot
fn errno_value(arena: &mut Arena, status: i32) -> Result<u32, i32> {
    let head = arena.text(b"errno", SYMBOL)?;
    let name = arena.text(errno_name(status), SYMBOL)?;
    list_items(arena, &[head, name])
}

/// @param arena where the value lives
/// @param value a value to test
/// @returns whether it is `(errno <name>)`
fn is_errno(arena: &Arena, value: u32) -> bool {
    let Ok(slot) = arena.get(value) else {
        return false;
    };
    if slot.tag != CONS {
        return false;
    }
    let Ok(head) = arena.get(slot.head) else {
        return false;
    };
    if head.tag != SYMBOL || arena.bytes_of(head).map_or(true, |name| name != b"errno") {
        return false;
    }
    let Ok(rest) = arena.get(slot.tail) else {
        return false;
    };
    if rest.tag != CONS {
        return false;
    }
    match arena.get(rest.tail) {
        Ok(last) => last.tag == NIL,
        Err(_) => false,
    }
}

/// Resolve a path against the current directory and write it out, absolute.
///
/// @param path what the program wrote
/// @param buffer where the absolute path goes
/// @returns how long it is, or a failure when it does not fit
fn resolve_path(path: &[u8], buffer: &mut [u8; PATH_LIMIT]) -> Result<usize, i32> {
    if path.is_empty() {
        return Err(fail(b"not a path"));
    }

    let mut length = 0usize;
    if path[0] != b'/' {
        let current = files();
        let mut index = 0usize;
        while index < current.cwd_len && length < buffer.len() {
            buffer[length] = current.cwd[index];
            length += 1;
            index += 1;
        }
    }

    let mut at = 0usize;
    while at < path.len() {
        let start = at;
        while at < path.len() && path[at] != b'/' {
            at += 1;
        }
        let part = &path[start..at];
        at += 1;
        if part.is_empty() || part == b"." {
            continue;
        }
        if part == b".." {
            while length > 1 && buffer[length - 1] != b'/' {
                length -= 1;
            }
            if length > 1 {
                length -= 1;
            }
            continue;
        }
        if length + 2 + part.len() > buffer.len() {
            return Err(fail(b"not a path"));
        }
        if length == 0 || buffer[length - 1] != b'/' {
            buffer[length] = b'/';
            length += 1;
        }
        for byte in part {
            buffer[length] = *byte;
            length += 1;
        }
    }

    if length == 0 {
        buffer[0] = b'/';
        length = 1;
    }
    Ok(length)
}

/// Stage a path for a syscall: resolved, NUL-terminated, at the staging buffer.
///
/// @param arena where the argument lives
/// @param id the primitive asking, for the message
/// @param value the argument
/// @returns the address the syscall reads the path from
fn stage_path(arena: &Arena, id: i64, value: u32) -> Result<u32, i32> {
    let bytes = text_of(arena, id, value)?;
    let mut path = [0u8; PATH_LIMIT];
    let length = resolve_path(bytes, &mut path)?;
    let buffer = stage();
    let mut index = 0usize;
    while index < length {
        buffer[index] = path[index];
        index += 1;
    }
    buffer[length] = 0;
    Ok(buffer.as_ptr() as u32)
}

/// What a session keeps between lines: how much of the arena and the machine it
/// has spent, and the frame its definitions live in.
///
/// A call of `wdos_eval` starts from nothing, because a parity check wants a fresh
/// program every time; a prompt wants the opposite, so `wdos_repl` resumes these
/// counters instead. The tables behind them are static, so resuming a counter is
/// all it takes to find the definitions still there.
struct Session {
    started: bool,
    texts: u32,
    slots: u32,
    frames: u32,
    bindings: u32,
    root: u32,
}

static mut SESSION: Session = Session {
    started: false,
    texts: 0,
    slots: 0,
    frames: 0,
    bindings: 0,
    root: 0,
};

/// @returns the session, borrowed for the length of one call
fn session() -> &'static mut Session {
    unsafe { &mut *addr_of_mut!(SESSION) }
}

/// Forget every definition, as a prompt that has just opened has none, and leave
/// the table allocation alone: the counters are what say where the session had
/// got to, so zeroing them is the whole of it.
pub(crate) fn session_forget() {
    let current = session();
    current.started = false;
    current.texts = 0;
    current.slots = 0;
    current.frames = 0;
    current.bindings = 0;
    current.root = 0;
}

/// The most bytes an image carries of the session's directory.
pub(crate) const IMAGE_DIR_CAPACITY: usize = PATH_LIMIT;

/// What an image carries of the session, so a prompt can pick up where another
/// one left off.
///
/// @param words where to write the words an image holds: `started`, `texts`,
///   `slots`, `frames`, `bindings`, `root`
/// @param dir where to write the directory its file calls resolve against
/// @returns how many bytes of `dir` the directory took
pub(crate) fn image_of_session(words: &mut [u32; 6], dir: &mut [u8]) -> u32 {
    let current = session();
    words[0] = u32::from(current.started);
    words[1] = current.texts;
    words[2] = current.slots;
    words[3] = current.frames;
    words[4] = current.bindings;
    words[5] = current.root;

    let files = files();
    let mut at = 0usize;
    while at < files.cwd_len && at < dir.len() {
        dir[at] = files.cwd[at];
        at += 1;
    }
    at as u32
}

/// Put a session back where an image left it: the counters that index its heap,
/// the frame its lines evaluate in and the directory its file calls resolve
/// against.
///
/// The output descriptor stays this machine's own: a handle names a table the
/// host owns, so an image carries what the session knew and not what it had open.
///
/// @param words the words an image holds, in the order `image_of_session` wrote them
/// @param dir the directory it carried
pub(crate) fn restore_session(words: &[u32], dir: &[u8]) {
    let current = session();
    current.started = words.first().is_some_and(|word| *word != 0);
    current.texts = words.get(1).copied().unwrap_or(0);
    current.slots = words.get(2).copied().unwrap_or(0);
    current.frames = words.get(3).copied().unwrap_or(0);
    current.bindings = words.get(4).copied().unwrap_or(0);
    current.root = words.get(5).copied().unwrap_or(0);

    let files = files();
    let mut at = 0usize;
    while at < dir.len() && at < files.cwd.len() {
        files.cwd[at] = dir[at];
        at += 1;
    }
    files.cwd_len = at;
}

/// Forget every definition, as a prompt that has just opened has none. A heap
/// reset forgets them too, through `reset_heap` in `src/lib.rs`, because a reset
/// hands the tables' addresses out again.
#[no_mangle]
pub extern "C" fn wdos_session_reset() {
    session_forget();
}

/// The forms a prompt stays quiet about: their value is the empty list, and a
/// line of `()` after each definition would bury the session. The prototype's
/// REPL keeps the same list.
const QUIET_NAMES: [&[u8]; 7] = [
    b"define",
    b"set!",
    b"display",
    b"write",
    b"newline",
    b"for-each",
    b"pwd",
];

/// @param arena where the form lives
/// @param form the form about to be evaluated
/// @returns the name of the form's head when it is a symbol, or `None`
fn head_name(arena: &Arena, form: u32) -> Option<&'static [u8]> {
    let slot = arena.get(form).ok()?;
    if slot.tag != CONS {
        return None;
    }
    let head = arena.get(slot.head).ok()?;
    if head.tag != SYMBOL {
        return None;
    }
    arena.bytes_of(head).ok()
}

/// @param name the form's head, when it was a symbol
/// @param arena where the value lives
/// @param value what the form evaluated to
/// @returns whether a prompt should print nothing about the form
fn quiet(name: Option<&[u8]>, arena: &Arena, value: u32) -> bool {
    let Some(name) = name else {
        return false;
    };
    match arena.get(value) {
        Ok(slot) if slot.tag == NIL => QUIET_NAMES.iter().any(|quiet| *quiet == name),
        _ => false,
    }
}

/// Move what one form printed into the transcript, a line each, and empty the
/// buffer so the next form starts with a clean screen. An empty line a program
/// printed on purpose stays: only the newline that ended the last line goes.
///
/// @param writer the transcript being built
/// @returns `Ok`, or `ERR_FULL` when the transcript no longer fits
fn flush_lines(writer: &mut Writer) -> Result<(), i32> {
    let bytes = stdout_bytes();
    let mut start = 0usize;
    let mut at = 0usize;
    while at < bytes.len() {
        if bytes[at] == b'\n' {
            writer.text(&bytes[start..at])?;
            writer.put(b'\n')?;
            start = at + 1;
        }
        at += 1;
    }
    clear_stdout();
    Ok(())
}

/// Remember what a line spent, so the next one starts where this one stopped.
///
/// @param current the session to record
/// @param arena where the line built values
/// @param machine where the line made frames and bindings
fn keep(current: &mut Session, arena: &Arena, machine: &Machine) {
    let (texts, slots) = arena.counters();
    let (frames, bindings) = machine.counters();
    current.texts = texts;
    current.slots = slots;
    current.frames = frames;
    current.bindings = bindings;
}

/// Read and evaluate one line in the session's environment, answering the lines
/// a prompt prints: what each form displayed, then the value it produced, and
/// nothing at all for a definition.
///
/// A failure stops the line where it happened, keeping the lines the forms
/// before it produced, and leaves its words in the failure buffer.
///
/// @param length how many bytes of `INPUT` hold the line
/// @returns how many bytes of transcript `wdos_out` holds, or an error code
#[no_mangle]
pub extern "C" fn wdos_repl(length: u32) -> i32 {
    repl_run(length, false, false)
}

/// Evaluate the same typed line again, after a file call it stopped on settled.
///
/// The line is answered from the log the first attempt left, so its writes,
/// unlinks and console output happen once.
///
/// @param length how many bytes of `INPUT` hold the line
/// @returns how many bytes of transcript `wdos_out` holds, an error code, or
///   `ERR_WAIT` when a call is still out
#[no_mangle]
pub extern "C" fn wdos_retry(length: u32) -> i32 {
    repl_run(length, false, true)
}

/// Read and evaluate a boot script, answering the lines it printed but none of the
/// values it computed: a boot prints what its programs said, not `#t` after each
/// `(load …)`.
///
/// @param length how many bytes of `INPUT` hold the script
/// @returns how many bytes of transcript `wdos_out` holds, or an error code
#[no_mangle]
pub extern "C" fn wdos_boot(length: u32) -> i32 {
    repl_run(length, true, false)
}

/// @param length how many bytes of `INPUT` hold the line
/// @param out_only whether values stay out of the transcript
/// @returns how many bytes of transcript `wdos_out` holds, or an error code
fn repl_run(length: u32, out_only: bool, retry: bool) -> i32 {
    if length as usize > INPUT_CAPACITY {
        return exhausted();
    }

    // A fresh line forgets what the last one answered; a retry replays it.
    if retry {
        crate::line_rewind();
    } else {
        crate::line_begin();
    }

    let current = session();
    let mut arena = Arena::resume(current.texts, current.slots);
    let mut machine = Machine::resume(current.frames, current.bindings);
    let mut reader = Reader::open(length as usize);
    let mut writer = Writer::new();
    clear_stdout();

    let frame = match ensure_root(current, &mut machine, &mut arena) {
        Ok(frame) => frame,
        Err(code) => return failure_code(code),
    };

    while !reader.at_end() {
        let form = match reader.form(&mut arena) {
            Ok(form) => form,
            Err(code) => {
                keep(current, &arena, &machine);
                return failure_code(code);
            }
        };
        let name = head_name(&arena, form);
        clear_stdout();

        // A call that answered `-1` while the last form was printed leaves the
        // line unfinished: stop here, and let the prompt try it again.
        if crate::waiting() {
            keep(current, &arena, &machine);
            return ERR_WAIT;
        }

        let value = match machine.eval(&mut arena, form, frame, 0) {
            Ok(value) => value,
            Err(code) => {
                let _ = flush_lines(&mut writer);
                keep(current, &arena, &machine);
                return failure_code(code);
            }
        };
        if let Err(code) = flush_lines(&mut writer) {
            return failure_code(code);
        }
        if !out_only && !quiet(name, &arena, value) {
            if let Err(code) = machine.print(&mut writer, &arena, value) {
                return failure_code(code);
            }
            let _ = writer.put(b'\n');
        }
    }

    if crate::waiting() {
        keep(current, &arena, &machine);
        return ERR_WAIT;
    }

    keep(current, &arena, &machine);
    writer.at() as i32
}

/// Build the session's environment the first time it is asked for, and answer the
/// frame every line of it evaluates in: the primitives, then whatever a definition
/// has added since.
///
/// @param current the session
/// @param machine where the frame is made
/// @param arena where the primitive symbols are built
/// @returns the root frame, or the code that stopped it
fn ensure_root(current: &mut Session, machine: &mut Machine, arena: &mut Arena) -> Result<u32, i32> {
    if current.started {
        return Ok(current.root);
    }
    let frame = machine.root(arena)?;
    current.root = frame;
    current.started = true;
    Ok(frame)
}

/// Bind the filesystem a machine has, as the shell does before its first prompt:
/// the names `src/lisp/fs.js` installs, over the syscalls the ABI already has.
/// `write` becomes the file call here, which is why it shadows the printer's.
///
/// @returns zero, or the code that stopped it
#[no_mangle]
pub extern "C" fn wdos_install_files() -> i32 {
    let current = session();
    let mut arena = Arena::resume(current.texts, current.slots);
    let mut machine = Machine::resume(current.frames, current.bindings);

    let frame = match ensure_root(current, &mut machine, &mut arena) {
        Ok(frame) => frame,
        Err(code) => return failure_code(code),
    };

    for (name, id) in FILES {
        let symbol = match arena.text(name, SYMBOL) {
            Ok(symbol) => symbol,
            Err(code) => return failure_code(code),
        };
        let primitive = match arena.slot(Slot {
            tag: PROCEDURE,
            value: id,
            ..EMPTY_SLOT
        }) {
            Ok(primitive) => primitive,
            Err(code) => return failure_code(code),
        };
        if let Err(code) = machine.define(&arena, frame, symbol, primitive) {
            return failure_code(code);
        }
    }

    // The console is a file like any other, so output has a descriptor from the
    // first line on. A session started over keeps the descriptor it had: the
    // handle lives in the machine, and the reset frees nothing the machine holds.
    if files().output < 0 {
        let buffer = stage();
        for (at, byte) in b"/dev/console\0".iter().enumerate() {
            buffer[at] = *byte;
        }
        let fd = crate::file(SYS_OPEN, buffer.as_ptr() as i32, OPEN_WRITE, 0, 0);
        files().output = if fd < 0 { -1 } else { fd };
    }

    keep(current, &arena, &machine);
    0
}

/// Evaluate the standard library a machine with no `/bin` still gets: the same
/// text `src/lisp/library.js` hands such a machine, in as many calls as the input
/// buffer needs, split between top-level forms.
///
/// @returns zero, or the code that stopped it
#[no_mangle]
pub extern "C" fn wdos_library() -> i32 {
    let source = crate::library::STANDARD_LIBRARY;
    let mut at = 0usize;
    while at < source.len() {
        let mut end = (at + INPUT_CAPACITY - 1).min(source.len());
        if end < source.len() {
            let mut depth = 0i32;
            let mut in_string = false;
            let mut cut = at;
            let mut index = at;
            while index < end {
                let byte = source[index];
                if in_string {
                    if byte == b'\\' {
                        index += 1;
                    } else if byte == b'"' {
                        in_string = false;
                    }
                } else if byte == b'"' {
                    in_string = true;
                } else if byte == b'(' {
                    depth += 1;
                } else if byte == b')' {
                    depth -= 1;
                } else if depth == 0 && byte == b'\n' {
                    cut = index + 1;
                }
                index += 1;
            }
            if cut > at {
                end = cut;
            }
        }

        let chunk = &source[at..end];
        for (offset, byte) in chunk.iter().enumerate() {
            write_input(offset, *byte);
        }
        let outcome = wdos_boot(chunk.len() as u32);
        if outcome < 0 {
            return outcome;
        }
        at = end;
    }
    0
}

/// Where a prompt reads the words of the last failure.
#[no_mangle]
pub extern "C" fn wdos_failure() -> u32 {
    failure_base()
}

/// @returns how many bytes of failure message `wdos_failure` holds
#[no_mangle]
pub extern "C" fn wdos_failure_length() -> u32 {
    failure_text().len() as u32
}

/// Where a host reads what the program printed.
#[no_mangle]
pub extern "C" fn wdos_stdout() -> u32 {
    stdout_base()
}

/// @returns how many bytes of program output the last call wrote
#[no_mangle]
pub extern "C" fn wdos_stdout_length() -> u32 {
    stdout_length() as u32
}
