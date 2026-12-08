//! The reader and printer, in `no_std`: the first slice of Track C3.
//!
//! `src/lisp/` is the prototype; this module is the same reader, written the way
//! the kernel has to be written. It reads a source string and prints every form
//! back in the representation `repr()` in `src/lisp/values.js` produces, so a
//! pace can ask both readers the same question and compare the answers.
//!
//! What it reads today: `;` comments, numbers (`3`, `-0.5`, `.25`, `1e3`),
//! symbols, `#t`/`#f`, characters (`#\a`, `#\space`, `#\newline`, `#\tab`,
//! `#\return`), strings with `\\ \" \n \t \r` escapes, lists in parentheses,
//! ``'``, `` ` ``, `,` and `,@` sugar. What it does not read yet — `[` `]`,
//! dotted pairs, `#;` datum comments — answers an error instead of guessing.
//!
//! A number is an integer when it has no `.` or exponent, so `3` stays exact and
//! `3.0` is the real that prints as `3`, exactly as the prototype's one number
//! type prints both.
//!
//! There are no panics here: every failure is a negative code, the arena is
//! checked before every write, recursion stops at a fixed depth, and integer
//! overflow is a read error. A trapping kernel is right for a bug and fatal for a
//! person typing.
//!
//! The buffers are `static mut` because a `no_std` kernel has nowhere else to put
//! them and exactly one machine calls in at a time; each access goes through
//! `addr_of!`/`addr_of_mut!`, so no reference outlives its call.

use core::ptr::{addr_of, addr_of_mut};

/// Bytes a host may write source into, before calling `wdos_parse`.
///
/// The buffers are small on purpose: they live below `MAP_BASE`, the band the
/// kernel's planes own (see `memory.rs`), so a bigger arena would land on the
/// screen.
pub const INPUT_CAPACITY: usize = 2048;

/// Bytes of printed forms one call may produce.
pub const OUTPUT_CAPACITY: usize = 1024;

/// Bytes of text — symbol names and string contents — the arena holds.
const TEXT_CAPACITY: usize = 16384;

/// Values one call may build: every atom and every cons cell.
const SLOT_CAPACITY: usize = 2048;

/// Elements one list literal may have, so the reader needs no recursion per item.
const LIST_CAPACITY: usize = 64;

/// How deep a form may nest before the reader gives up.
const DEPTH_LIMIT: u32 = 64;

/// The source ended too early, or is not something this reader knows.
pub const ERR_READ: i32 = -1;

/// An arena, a list or the output buffer ran out of room.
pub const ERR_FULL: i32 = -2;

/// The source stopped in the middle of a form. A prompt reads more before it
/// calls this a failure, so it is a code of its own rather than `ERR_READ`; it is
/// -4 because -3 is the evaluator's "still waiting" and a prompt tells them apart.
pub const ERR_INCOMPLETE: i32 = -4;

/// Where the source of the last incomplete read stopped.
pub(crate) const INCOMPLETE_FORM: u8 = 0;
pub(crate) const INCOMPLETE_LIST: u8 = 1;
pub(crate) const INCOMPLETE_STRING: u8 = 2;
pub(crate) const INCOMPLETE_HASH: u8 = 3;
pub(crate) const INCOMPLETE_CHAR: u8 = 4;

static mut INCOMPLETE_AT: u8 = INCOMPLETE_FORM;

/// @param place what the source stopped in the middle of
/// @returns `ERR_INCOMPLETE`, with that place remembered so a prompt can say what
///   is missing
fn incomplete(place: u8) -> i32 {
    unsafe {
        INCOMPLETE_AT = place;
    }
    ERR_INCOMPLETE
}

/// @returns what the last incomplete source stopped in the middle of
pub(crate) fn incomplete_place() -> u8 {
    unsafe { INCOMPLETE_AT }
}

pub(crate) const NIL: u8 = 0;
pub(crate) const BOOL: u8 = 1;
pub(crate) const INT: u8 = 2;
pub(crate) const CHAR: u8 = 3;
pub(crate) const TEXT: u8 = 4;
pub(crate) const SYMBOL: u8 = 5;
pub(crate) const CONS: u8 = 6;

/// A real number, its `f64` bits stored in a slot's `value`.
pub(crate) const REAL: u8 = 8;

/// One value, in a flat table: a tag and the fields that tag uses.
#[derive(Clone, Copy)]
pub(crate) struct Slot {
    pub(crate) tag: u8,
    /// An integer, a boolean as 0/1, a character's code, or a body's id.
    pub(crate) value: i64,
    /// Where a symbol's name or a string's text starts in the text arena.
    pub(crate) start: u32,
    /// How many bytes that text takes.
    pub(crate) length: u32,
    /// The first element of a list, or a procedure's parameter list.
    pub(crate) head: u32,
    /// The rest of a list, or a procedure's body.
    pub(crate) tail: u32,
}

pub(crate) const EMPTY_SLOT: Slot = Slot {
    tag: NIL,
    value: 0,
    start: 0,
    length: 0,
    head: 0,
    tail: 0,
};

/// Bytes the message of a failure may take: what a `guard` reads back.
const FAILURE_CAPACITY: usize = 256;

/// Bytes a program's own output may take, which a host reads from the module.
const STDOUT_CAPACITY: usize = 768;

static mut INPUT: [u8; INPUT_CAPACITY] = [0; INPUT_CAPACITY];
static mut OUTPUT: [u8; OUTPUT_CAPACITY] = [0; OUTPUT_CAPACITY];
static mut FAILURE: [u8; FAILURE_CAPACITY] = [0; FAILURE_CAPACITY];
static mut STDOUT: [u8; STDOUT_CAPACITY] = [0; STDOUT_CAPACITY];
static mut STDOUT_LENGTH: usize = 0;
static mut FAILURE_LENGTH: usize = 0;
/// Where the text arena and the value table sit in the heap, by index.
const TEXT_TABLE: usize = 0;
const SLOT_TABLE: usize = 1;

/// @param at where in the input buffer to write
/// @param byte the byte to write there
pub(crate) fn write_input(at: usize, byte: u8) {
    unsafe {
        *addr_of_mut!(INPUT).cast::<u8>().add(at) = byte;
    }
}

/// @returns where the text arena is once it has been allocated
fn text_pointer() -> Option<*mut u8> {
    crate::table(TEXT_TABLE, TEXT_CAPACITY as u32).map(|at| at as usize as *mut u8)
}

/// @returns where the value table is once it has been allocated
fn slot_pointer() -> Option<*mut Slot> {
    crate::table(SLOT_TABLE, (SLOT_CAPACITY * core::mem::size_of::<Slot>()) as u32)
        .map(|at| at as usize as *mut Slot)
}

/// @returns the value table, for reading; empty when the heap cannot hold it
fn slots() -> &'static [Slot] {
    match slot_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts(base, SLOT_CAPACITY) },
        None => &[],
    }
}

/// @returns the text arena, for reading; empty when the heap cannot hold it
fn text_arena() -> &'static [u8] {
    match text_pointer() {
        Some(base) => unsafe { core::slice::from_raw_parts(base, TEXT_CAPACITY) },
        None => &[],
    }
}

/// Everything one call builds, and how much room is left.
pub(crate) struct Arena {
    used_text: u32,
    used_slots: u32,
}

impl Arena {
    /// @returns a fresh arena, which forgets whatever the last call built
    pub(crate) fn new() -> Self {
        Arena {
            used_text: 0,
            used_slots: 0,
        }
    }

    /// @param texts how much text a session has already used
    /// @param slots how many slots it has already taken
    /// @returns the arena the last line left behind
    pub(crate) fn resume(texts: u32, slots: u32) -> Self {
        Arena {
            used_text: texts,
            used_slots: slots,
        }
    }

    /// @returns the two counters, so a session can pick up where it stopped
    pub(crate) fn counters(&self) -> (u32, u32) {
        (self.used_text, self.used_slots)
    }

    /// @param slot the value to store
    /// @returns its index, or `ERR_FULL` when the table is full
    pub(crate) fn slot(&mut self, slot: Slot) -> Result<u32, i32> {
        if self.used_slots as usize >= SLOT_CAPACITY {
            return Err(ERR_FULL);
        }
        let index = self.used_slots;
        let Some(base) = slot_pointer() else {
            return Err(ERR_FULL);
        };
        unsafe {
            *base.add(index as usize) = slot;
        }
        self.used_slots += 1;
        Ok(index)
    }

    /// @param value the integer to store
    /// @returns its index, or `ERR_FULL`
    pub(crate) fn integer(&mut self, value: i64) -> Result<u32, i32> {
        self.slot(Slot {
            tag: INT,
            value,
            ..EMPTY_SLOT
        })
    }

    /// @param value the real to store
    /// @returns its index, or `ERR_FULL`
    pub(crate) fn real(&mut self, value: f64) -> Result<u32, i32> {
        self.slot(Slot {
            tag: REAL,
            value: value.to_bits() as i64,
            ..EMPTY_SLOT
        })
    }

    /// @param code a character's code point
    /// @returns its index, or `ERR_FULL`
    pub(crate) fn character(&mut self, code: u32) -> Result<u32, i32> {
        self.slot(Slot {
            tag: CHAR,
            value: i64::from(code),
            ..EMPTY_SLOT
        })
    }

    /// @param flag what the boolean holds
    /// @returns its index, or `ERR_FULL`
    pub(crate) fn boolean(&mut self, flag: bool) -> Result<u32, i32> {
        self.slot(Slot {
            tag: BOOL,
            value: i64::from(flag),
            ..EMPTY_SLOT
        })
    }

    /// @returns a fresh empty list, or `ERR_FULL`
    pub(crate) fn nil(&mut self) -> Result<u32, i32> {
        self.slot(Slot { ..EMPTY_SLOT })
    }

    /// Copy bytes into the text arena and make a value that names them.
    ///
    /// @param data the bytes to copy
    /// @param tag `TEXT` for a string, `SYMBOL` for a name
    /// @returns its index, or `ERR_FULL`
    pub(crate) fn text(&mut self, data: &[u8], tag: u8) -> Result<u32, i32> {
        let start = self.used_text as usize;
        if start + data.len() > TEXT_CAPACITY {
            return Err(ERR_FULL);
        }
        let Some(arena) = text_pointer() else {
            return Err(ERR_FULL);
        };
        unsafe {
            for (offset, byte) in data.iter().enumerate() {
                *arena.add(start + offset) = *byte;
            }
        }
        self.used_text += data.len() as u32;
        self.slot(Slot {
            tag,
            start: start as u32,
            length: data.len() as u32,
            ..EMPTY_SLOT
        })
    }

    /// @param head the first element
    /// @param tail the rest
    /// @returns the new cell's index, or `ERR_FULL`
    pub(crate) fn cons(&mut self, head: u32, tail: u32) -> Result<u32, i32> {
        self.slot(Slot {
            tag: CONS,
            head,
            tail,
            ..EMPTY_SLOT
        })
    }

    /// @param index a value this arena built
    /// @returns it, or `ERR_READ` for an index outside the table
    pub(crate) fn get(&self, index: u32) -> Result<Slot, i32> {
        if index >= self.used_slots {
            return Err(ERR_READ);
        }
        Ok(slots()[index as usize])
    }

    /// @param slot a text or symbol value
    /// @returns the bytes it names, or `ERR_READ` when they are out of range
    pub(crate) fn bytes_of(&self, slot: Slot) -> Result<&'static [u8], i32> {
        let start = slot.start as usize;
        let end = start + slot.length as usize;
        if end > self.used_text as usize {
            return Err(ERR_READ);
        }
        Ok(&text_arena()[start..end])
    }
}

/// A cursor over the input buffer.
pub(crate) struct Reader {
    source: *const u8,
    at: usize,
    length: usize,
}

impl Reader {
    /// @param length how many bytes of `INPUT` to read
    /// @returns a reader at the start of them
    pub(crate) fn open(length: usize) -> Self {
        Reader {
            source: addr_of!(INPUT) as *const u8,
            at: 0,
            length,
        }
    }

    /// A reader over source that is not the input buffer, which is how a loaded
    /// file is read while the line that asked for it is still in `INPUT`.
    ///
    /// @param address where the source starts in memory
    /// @param length how many bytes of it to read
    /// @returns a reader at the start of them
    pub(crate) fn at_address(address: u32, length: usize) -> Self {
        Reader {
            source: address as usize as *const u8,
            at: 0,
            length,
        }
    }

    /// Skip whitespace and comments, then report whether the source is done.
    ///
    /// @returns whether nothing is left to read
    pub(crate) fn at_end(&mut self) -> bool {
        self.skip_space();
        self.peek().is_none()
    }

    /// Read the next form, the whole source's worth of forms having been skipped
    /// by [`Reader::at_end`].
    ///
    /// @param arena where the form is built
    /// @returns the form's value index
    pub(crate) fn form(&mut self, arena: &mut Arena) -> Result<u32, i32> {
        self.read_form(arena, 0)
    }

    /// @returns the next byte, without consuming it
    pub(crate) fn peek(&self) -> Option<u8> {
        if self.at < self.length {
            Some(unsafe { *self.source.add(self.at) })
        } else {
            None
        }
    }

    /// @returns the bytes left to read
    fn rest(&self) -> &[u8] {
        unsafe { core::slice::from_raw_parts(self.source.add(self.at), self.length - self.at) }
    }

    /// @returns the next byte, consuming it
    pub(crate) fn bump(&mut self) -> Option<u8> {
        let byte = self.peek()?;
        self.at += 1;
        Some(byte)
    }

    /// Skip whitespace and `;` comments.
    pub(crate) fn skip_space(&mut self) {
        loop {
            match self.peek() {
                Some(b' ') | Some(b'\n') | Some(b'\t') | Some(b'\r') => self.at += 1,
                Some(b';') => {
                    while let Some(byte) = self.bump() {
                        if byte == b'\n' {
                            break;
                        }
                    }
                }
                _ => return,
            }
        }
    }

    /// Read every form and print each one.
    ///
    /// @param arena where the values are built
    /// @param writer where the printed forms go
    /// @returns `Ok` when the source is exhausted
    pub(crate) fn read_all(&mut self, arena: &mut Arena, writer: &mut Writer) -> Result<(), i32> {
        let mut first = true;
        loop {
            self.skip_space();
            if self.peek().is_none() {
                return Ok(());
            }
            let form = self.read_form(arena, 0)?;
            if !first {
                writer.put(b' ')?;
            }
            writer.value(arena, form)?;
            first = false;
        }
    }

    /// @param arena where the value is built
    /// @param depth how deep the form sits
    /// @returns the value's index
    pub(crate) fn read_form(&mut self, arena: &mut Arena, depth: u32) -> Result<u32, i32> {
        if depth > DEPTH_LIMIT {
            return Err(ERR_READ);
        }
        self.skip_space();

        match self.peek() {
            // Nothing left where a form should start is not a fault: more source
            // could still hold it.
            None => Err(incomplete(INCOMPLETE_FORM)),
            Some(b'(') => self.read_list(arena, depth),
            Some(b'\'') => {
                self.at += 1;
                self.sugar(arena, b"quote", depth)
            }
            Some(b'`') => {
                self.at += 1;
                self.sugar(arena, b"quasiquote", depth)
            }
            Some(b',') => {
                self.at += 1;
                if self.peek() == Some(b'@') {
                    self.at += 1;
                    self.sugar(arena, b"unquote-splicing", depth)
                } else {
                    self.sugar(arena, b"unquote", depth)
                }
            }
            Some(b'#') => self.read_hash(arena),
            Some(b'"') => self.read_string(arena),
            Some(_) => self.read_atom(arena),
        }
    }

    /// Read the form after a quoting character and wrap it in the form that
    /// character is short for: `'x` is `(quote x)`, `` `x `` is
    /// `(quasiquote x)`, `,x` is `(unquote x)` and `,@x` is
    /// `(unquote-splicing x)`.
    ///
    /// @param arena where the form is built
    /// @param name the wrapping symbol's name
    /// @param depth how deep the form sits
    /// @returns the wrapping form's index
    fn sugar(&mut self, arena: &mut Arena, name: &[u8], depth: u32) -> Result<u32, i32> {
        let inner = self.read_form(arena, depth + 1)?;
        let rest = arena.nil()?;
        let list = arena.cons(inner, rest)?;
        let symbol = arena.text(name, SYMBOL)?;
        arena.cons(symbol, list)
    }

    /// @param arena where the list is built
    /// @param depth how deep the list sits
    /// @returns the first cell's index, or the empty list's
    pub(crate) fn read_list(&mut self, arena: &mut Arena, depth: u32) -> Result<u32, i32> {
        self.at += 1;
        let mut items = [0u32; LIST_CAPACITY];
        let mut count = 0usize;

        loop {
            self.skip_space();
            match self.peek() {
                None => return Err(incomplete(INCOMPLETE_LIST)),
                Some(b')') => {
                    self.at += 1;
                    break;
                }
                Some(_) => {
                    if count >= LIST_CAPACITY {
                        return Err(ERR_FULL);
                    }
                    items[count] = self.read_form(arena, depth + 1)?;
                    count += 1;
                }
            }
        }

        let mut tail = arena.nil()?;
        while count > 0 {
            count -= 1;
            tail = arena.cons(items[count], tail)?;
        }
        Ok(tail)
    }

    /// Read `#t`, `#f` or a character.
    ///
    /// @param arena where the value is built
    /// @returns its index
    pub(crate) fn read_hash(&mut self, arena: &mut Arena) -> Result<u32, i32> {
        self.at += 1;
        match self.bump() {
            Some(b't') => arena.boolean(true),
            Some(b'f') => arena.boolean(false),
            Some(b'\\') => {
                if self.rest().is_empty() {
                    return Err(incomplete(INCOMPLETE_CHAR));
                }
                // A character is a code point, so `#\é` takes both its bytes and
                // a named one is still spelled in ASCII letters.
                let (first, width) = decode_point(self.rest());
                self.at += width;
                if first >= 0x80 || !(first as u8).is_ascii_alphabetic() {
                    return arena.character(first);
                }

                let mut name = [0u8; 16];
                let mut length = 0usize;
                if width == 1 {
                    name[0] = first as u8;
                    length = 1;
                }
                while width == 1 && length < name.len() {
                    match self.peek() {
                        Some(byte) if byte.is_ascii_alphabetic() => {
                            name[length] = byte;
                            length += 1;
                            self.at += 1;
                        }
                        _ => break,
                    }
                }

                if length == 1 {
                    return arena.character(first);
                }
                let code = match &name[..length] {
                    b"space" => u32::from(b' '),
                    b"newline" => u32::from(b'\n'),
                    b"tab" => u32::from(b'\t'),
                    b"return" => u32::from(b'\r'),
                    _ => return Err(ERR_READ),
                };
                arena.character(code)
            }
            None => Err(incomplete(INCOMPLETE_HASH)),
            _ => Err(ERR_READ),
        }
    }

    /// Read a string literal, with the escapes the prototype knows.
    ///
    /// @param arena where the string is built
    /// @returns its index
    pub(crate) fn read_string(&mut self, arena: &mut Arena) -> Result<u32, i32> {
        self.at += 1;
        let mut text = [0u8; 256];
        let mut length = 0usize;

        loop {
            let byte = self
                .bump()
                .ok_or_else(|| incomplete(INCOMPLETE_STRING))?;
            let value = match byte {
                b'"' => break,
                b'\\' => match self
                    .bump()
                    .ok_or_else(|| incomplete(INCOMPLETE_STRING))?
                {
                    b'n' => b'\n',
                    b't' => b'\t',
                    b'r' => b'\r',
                    b'"' => b'"',
                    b'\\' => b'\\',
                    _ => return Err(ERR_READ),
                },
                other => other,
            };
            if length >= text.len() {
                return Err(ERR_FULL);
            }
            text[length] = value;
            length += 1;
        }

        arena.text(&text[..length], TEXT)
    }

    /// Read an atom: an integer when it is all digits, a symbol otherwise.
    ///
    /// @param arena where the value is built
    /// @returns its index
    pub(crate) fn read_atom(&mut self, arena: &mut Arena) -> Result<u32, i32> {
        let mut name = [0u8; 128];
        let mut length = 0usize;

        while let Some(byte) = self.peek() {
            if is_delimiter(byte) {
                break;
            }
            if length >= name.len() {
                return Err(ERR_FULL);
            }
            name[length] = byte;
            length += 1;
            self.at += 1;
        }
        if length == 0 {
            return Err(ERR_READ);
        }

        let atom = &name[..length];
        if let Some(value) = integer_of(atom) {
            return arena.integer(value);
        }
        if let Some(value) = real_of(atom)? {
            return arena.real(value);
        }
        arena.text(atom, SYMBOL)
    }
}

/// @param bytes bytes with at least one, UTF-8 at the front
/// @returns the code point they start with and how many bytes it took
pub(crate) fn decode_point(bytes: &[u8]) -> (u32, usize) {
    let first = match bytes.first() {
        Some(byte) => *byte,
        None => return (0, 1),
    };
    let width = match first {
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF7 => 4,
        _ => 1,
    };
    if width == 1 || bytes.len() < width {
        return (u32::from(first), 1);
    }

    // The lead byte's low bits, then six more from each continuation.
    let mut code = u32::from(first & (0xFFu8 >> (width + 1)));
    for offset in 1..width {
        let byte = bytes[offset];
        if byte & 0xC0 != 0x80 {
            return (u32::from(first), 1);
        }
        code = (code << 6) | u32::from(byte & 0x3F);
    }
    (code, width)
}

/// @param code the code point to write
/// @param buffer room for the four bytes a code point can take
/// @returns how many bytes it took
pub(crate) fn encode_point(code: u32, buffer: &mut [u8; 4]) -> usize {
    if code < 0x80 {
        buffer[0] = code as u8;
        1
    } else if code < 0x800 {
        buffer[0] = 0xC0 | (code >> 6) as u8;
        buffer[1] = 0x80 | (code & 0x3F) as u8;
        2
    } else if code < 0x10000 {
        buffer[0] = 0xE0 | (code >> 12) as u8;
        buffer[1] = 0x80 | ((code >> 6) & 0x3F) as u8;
        buffer[2] = 0x80 | (code & 0x3F) as u8;
        3
    } else {
        buffer[0] = 0xF0 | (code >> 18) as u8;
        buffer[1] = 0x80 | ((code >> 12) & 0x3F) as u8;
        buffer[2] = 0x80 | ((code >> 6) & 0x3F) as u8;
        buffer[3] = 0x80 | (code & 0x3F) as u8;
        4
    }
}

/// @param byte a byte of source
/// @returns whether it ends an atom
fn is_delimiter(byte: u8) -> bool {
    matches!(
        byte,
        b' ' | b'\n' | b'\t' | b'\r' | b'(' | b')' | b'"' | b'\'' | b'`' | b',' | b';' | b'#'
    )
}

/// An integer when the atom is one, with overflow as "not an integer".
///
/// @param atom the atom's bytes
/// @returns the value, or `None` when the atom is a symbol
pub(crate) fn integer_of(atom: &[u8]) -> Option<i64> {
    let mut at = 0usize;
    let mut negative = false;
    match atom.first() {
        Some(b'-') => {
            negative = true;
            at = 1;
        }
        Some(b'+') => at = 1,
        _ => {}
    }
    if at >= atom.len() {
        return None;
    }

    let mut value: i64 = 0;
    while at < atom.len() {
        let digit = atom[at];
        if !digit.is_ascii_digit() {
            return None;
        }
        value = value.checked_mul(10)?.checked_add(i64::from(digit - b'0'))?;
        at += 1;
    }
    Some(if negative { -value } else { value })
}

/// A real when the atom is one: a decimal, with or without an exponent.
///
/// @param atom the atom's bytes
/// @returns the value, `None` when the atom is a symbol, or `ERR_READ` when it
/// is shaped like a number but has no real answer (`1e999` is not finite)
pub(crate) fn real_of(atom: &[u8]) -> Result<Option<f64>, i32> {
    let mut at = 0usize;
    if matches!(atom.first(), Some(b'+') | Some(b'-')) {
        at = 1;
    }

    let mut digits = 0usize;
    while at < atom.len() && atom[at].is_ascii_digit() {
        at += 1;
        digits += 1;
    }
    let mut real = false;
    if at < atom.len() && atom[at] == b'.' {
        real = true;
        at += 1;
        while at < atom.len() && atom[at].is_ascii_digit() {
            at += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return Ok(None);
    }
    if at < atom.len() && (atom[at] == b'e' || atom[at] == b'E') {
        real = true;
        at += 1;
        if at < atom.len() && (atom[at] == b'+' || atom[at] == b'-') {
            at += 1;
        }
        let mut exponent = 0usize;
        while at < atom.len() && atom[at].is_ascii_digit() {
            at += 1;
            exponent += 1;
        }
        if exponent == 0 {
            return Ok(None);
        }
    }
    if at != atom.len() {
        return Ok(None);
    }

    // A plain integer already went through `integer_of`.
    if !real {
        return Ok(None);
    }
    let text = core::str::from_utf8(atom).map_err(|_| ERR_READ)?;
    // A literal can leave the finite reals — `1e999` — and the prototype reads
    // that as an infinity rather than refusing it.
    match text.parse::<f64>() {
        Ok(value) => Ok(Some(value)),
        Err(_) => Ok(None),
    }
}

/// Which buffer a writer fills.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Target {
    /// The printed forms a host reads after `wdos_parse` or `wdos_eval`.
    Forms,
    /// The message of a failure, which a `guard` reads back.
    Failure,
    /// What a program printed, which a host reads separately.
    Output,
}

/// A cursor over one of the module's buffers.
pub(crate) struct Writer {
    at: usize,
    target: Target,
}

impl Writer {
    /// @returns a writer at the start of the forms buffer
    pub(crate) fn new() -> Self {
        Writer {
            at: 0,
            target: Target::Forms,
        }
    }

    /// @param target which buffer to fill
    /// @param at where to start in it
    /// @returns a writer there
    pub(crate) fn onto(target: Target, at: usize) -> Self {
        Writer { at, target }
    }

    /// @returns how many bytes have been written
    pub(crate) fn at(&self) -> usize {
        self.at
    }

    /// @param byte the byte to append
    /// @returns `Ok`, or `ERR_FULL` when the buffer is full
    pub(crate) fn put(&mut self, byte: u8) -> Result<(), i32> {
        let capacity = match self.target {
            Target::Forms => OUTPUT_CAPACITY,
            Target::Failure => FAILURE_CAPACITY,
            Target::Output => STDOUT_CAPACITY,
        };
        if self.at >= capacity {
            return Err(ERR_FULL);
        }
        let at = self.at;
        unsafe {
            match self.target {
                Target::Forms => (*addr_of_mut!(OUTPUT))[at] = byte,
                Target::Failure => (*addr_of_mut!(FAILURE))[at] = byte,
                Target::Output => (*addr_of_mut!(STDOUT))[at] = byte,
            }
        }
        self.at += 1;
        Ok(())
    }

    /// Write a value the way `display` writes it: a string's bytes, a
    /// character itself, anything else as `repr()` prints it.
    ///
    /// @param arena where the value lives
    /// @param index the value to write
    /// @returns `Ok`, or an error
    pub(crate) fn display_value(&mut self, arena: &Arena, index: u32) -> Result<(), i32> {
        let slot = arena.get(index)?;
        match slot.tag {
            TEXT => self.text(arena.bytes_of(slot)?),
            CHAR => self.character(slot.value as u32),
            _ => self.value(arena, index),
        }
    }

    /// @param bytes the bytes to append
    /// @returns `Ok`, or `ERR_FULL`
    pub(crate) fn text(&mut self, bytes: &[u8]) -> Result<(), i32> {
        for byte in bytes {
            self.put(*byte)?;
        }
        Ok(())
    }

    /// @param arena where the value lives
    /// @param index the value to print
    /// @returns `Ok`, or an error
    pub(crate) fn value(&mut self, arena: &Arena, index: u32) -> Result<(), i32> {
        self.value_at(arena, index, 0)
    }

    /// @param arena where the value lives
    /// @param index the value to print
    /// @param depth how deep it sits
    /// @returns `Ok`, or an error
    pub(crate) fn value_at(&mut self, arena: &Arena, index: u32, depth: u32) -> Result<(), i32> {
        if depth > DEPTH_LIMIT {
            return Err(ERR_READ);
        }
        let slot = arena.get(index)?;

        match slot.tag {
            NIL => self.text(b"()"),
            BOOL => self.text(if slot.value != 0 { b"#t" } else { b"#f" }),
            INT => self.integer(slot.value),
            CHAR => {
                self.text(b"#\\")?;
                self.character(slot.value as u32)
            }
            REAL => self.real(f64::from_bits(slot.value as u64)),
            TEXT => {
                let bytes = arena.bytes_of(slot)?;
                self.string(bytes)
            }
            SYMBOL => {
                let bytes = arena.bytes_of(slot)?;
                self.text(bytes)
            }
            CONS => {
                self.put(b'(')?;
                let mut first = true;
                let mut cursor = index;
                loop {
                    let cell = arena.get(cursor)?;
                    if cell.tag != CONS {
                        return Err(ERR_READ);
                    }
                    if !first {
                        self.put(b' ')?;
                    }
                    self.value_at(arena, cell.head, depth + 1)?;
                    first = false;

                    let tail = arena.get(cell.tail)?;
                    match tail.tag {
                        CONS => cursor = cell.tail,
                        NIL => break,
                        _ => return Err(ERR_READ),
                    }
                }
                self.put(b')')
            }
            _ => Err(ERR_READ),
        }
    }

    /// @param value the integer to print
    /// @returns `Ok`, or `ERR_FULL`
    pub(crate) fn integer(&mut self, value: i64) -> Result<(), i32> {
        let mut digits = [0u8; 24];
        let mut at = digits.len();
        let negative = value < 0;
        let mut magnitude = value.unsigned_abs();

        if magnitude == 0 {
            at -= 1;
            digits[at] = b'0';
        }
        while magnitude > 0 {
            at -= 1;
            digits[at] = b'0' + (magnitude % 10) as u8;
            magnitude /= 10;
        }
        if negative {
            at -= 1;
            digits[at] = b'-';
        }
        self.text(&digits[at..])
    }

    /// Print a real the way `repr()` prints one.
    ///
    /// `core`'s shortest-round-trip formatting agrees with `String(n)` for the
    /// values a form can produce here — including integral ones, which print
    /// without a trailing `.0` — except for exponents below `1e-6` or at `1e21`
    /// and up, where JavaScript switches notation. `-0` prints as `0`, as
    /// `repr()` does, and a value with no finite form prints the way `repr()`
    /// prints it too: `+inf.0`, `-inf.0`, `+nan.0`.
    ///
    /// @param value the real to print
    /// @returns `Ok`, or an error
    pub(crate) fn real(&mut self, value: f64) -> Result<(), i32> {
        if value == 0.0 {
            return self.put(b'0');
        }
        if value.is_nan() {
            return self.text(b"+nan.0");
        }
        if value.is_infinite() {
            return self.text(if value > 0.0 { b"+inf.0" } else { b"-inf.0" });
        }
        let mut sink = Sink { writer: self };
        match core::fmt::write(&mut sink, format_args!("{}", value)) {
            Ok(()) => Ok(()),
            Err(_) => Err(ERR_FULL),
        }
    }

    /// @param code the character's code point
    /// @returns `Ok`, or an error
    pub(crate) fn character(&mut self, code: u32) -> Result<(), i32> {
        match code {
            0x20 => self.text(b"space"),
            0x0A => self.text(b"newline"),
            0x09 => self.text(b"tab"),
            0x0D => self.text(b"return"),
            _ => {
                let mut bytes = [0u8; 4];
                let width = encode_point(code, &mut bytes);
                self.text(&bytes[..width])
            }
        }
    }

    /// @param bytes the string's contents
    /// @returns `Ok`, or an error
    pub(crate) fn string(&mut self, bytes: &[u8]) -> Result<(), i32> {
        self.put(b'"')?;
        for byte in bytes {
            match byte {
                b'"' => self.text(b"\\\"")?,
                b'\\' => self.text(b"\\\\")?,
                b'\n' => self.text(b"\\n")?,
                b'\t' => self.text(b"\\t")?,
                b'\r' => self.text(b"\\r")?,
                0x08 => self.text(b"\\b")?,
                0x0c => self.text(b"\\f")?,
                other if *other < 0x20 => {
                    self.text(b"\\u00")?;
                    self.put(hex_digit(other >> 4))?;
                    self.put(hex_digit(other & 0x0f))?;
                }
                other => self.put(*other)?,
            }
        }
        self.put(b'"')
    }
}

/// @returns where a host reads what a program printed
pub(crate) fn stdout_base() -> u32 {
    addr_of_mut!(STDOUT) as u32
}

/// @returns the bytes of program output the last call wrote
pub(crate) fn stdout_bytes() -> &'static [u8] {
    let buffer: &'static [u8; STDOUT_CAPACITY] = unsafe { &*addr_of!(STDOUT) };
    &buffer[..stdout_length()]
}

/// @returns how many bytes of program output the last call wrote
pub(crate) fn stdout_length() -> usize {
    unsafe { *addr_of!(STDOUT_LENGTH) }
}

/// @param length the new length of the program's output
pub(crate) fn set_stdout_length(length: usize) {
    unsafe {
        *addr_of_mut!(STDOUT_LENGTH) = length;
    }
}

/// Forget what the last call printed, so a host reads only this call's output.
pub(crate) fn clear_stdout() {
    set_stdout_length(0);
}

/// @returns where a host reads the message the last failure left
pub(crate) fn failure_base() -> u32 {
    addr_of!(FAILURE) as usize as u32
}

/// @returns the message the last failure left
pub(crate) fn failure_text() -> &'static [u8] {
    let length = unsafe { *addr_of!(FAILURE_LENGTH) };
    let buffer: &'static [u8; FAILURE_CAPACITY] = unsafe { &*addr_of!(FAILURE) };
    &buffer[..length]
}

/// @param length how long the last failure's message is
pub(crate) fn set_failure_length(length: usize) {
    unsafe {
        *addr_of_mut!(FAILURE_LENGTH) = length;
    }
}

/// The output buffer, as the sink `core::fmt` writes a real into.
struct Sink<'a> {
    writer: &'a mut Writer,
}

impl core::fmt::Write for Sink<'_> {
    /// @param text the formatted text
    /// @returns `Ok`, or an error when the buffer is full
    fn write_str(&mut self, text: &str) -> core::fmt::Result {
        self.writer.text(text.as_bytes()).map_err(|_| core::fmt::Error)
    }
}

/// @param value a nibble
/// @returns its lowercase hexadecimal digit
fn hex_digit(value: u8) -> u8 {
    match value {
        0..=9 => b'0' + value,
        _ => b'a' + (value - 10),
    }
}

/// Where a host writes source before calling [`wdos_parse`].
#[no_mangle]
pub extern "C" fn wdos_in() -> u32 {
    addr_of_mut!(INPUT) as u32
}

/// Where a host reads the printed forms after calling [`wdos_parse`].
#[no_mangle]
pub extern "C" fn wdos_out() -> u32 {
    addr_of_mut!(OUTPUT) as u32
}

/// Read every form in `INPUT[..length]` and print them space-separated.
///
/// @param length how many bytes of source to read
/// @returns the number of bytes printed, or a negative error code
#[no_mangle]
pub extern "C" fn wdos_parse(length: u32) -> i32 {
    if length as usize > INPUT_CAPACITY {
        return ERR_FULL;
    }

    let mut arena = Arena::new();
    let mut reader = Reader::open(length as usize);
    let mut writer = Writer::new();

    match reader.read_all(&mut arena, &mut writer) {
        Ok(()) => writer.at as i32,
        Err(code) => code,
    }
}
