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
//! What it does not evaluate yet: `quasiquote`, `do`, `guard`, macros, named
//! `let`, and the string and character primitives. A fold that leaves the finite
//! reals (`1e308 * 10`) is an error, not an infinity nobody can print. What is
//! not here answers an error instead of guessing.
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

use core::ptr::{addr_of, addr_of_mut};

use crate::reader::{
    Arena, Reader, Slot, Writer, BOOL, CHAR, CONS, ERR_FULL, INPUT_CAPACITY, INT, NIL, REAL, SYMBOL,
    TEXT,
};

/// The tag a procedure's slot carries.
const PROCEDURE: u8 = 7;

/// Frames one call may make: the root, and one per closure call and `let`.
const FRAME_CAPACITY: usize = 64;

/// Bindings one call may define across all its frames.
const BINDING_CAPACITY: usize = 512;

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

const EMPTY_FRAME: Frame = Frame {
    parent: NO_FRAME,
    head: NO_FRAME,
};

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

const EMPTY_BINDING: Binding = Binding {
    name: NO_FRAME,
    value: NO_FRAME,
    next: NO_FRAME,
};

static mut FRAMES: [Frame; FRAME_CAPACITY] = [EMPTY_FRAME; FRAME_CAPACITY];
static mut BINDINGS: [Binding; BINDING_CAPACITY] = [EMPTY_BINDING; BINDING_CAPACITY];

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

/// Every primitive the root frame binds: its name and its number.
const PRIMITIVES: [(&[u8], i64); 38] = [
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
];

/// @returns the frame table, for reading
fn frames() -> &'static [Frame] {
    unsafe { &*addr_of!(FRAMES) }
}

/// @returns the frame table, for writing
fn frames_mut() -> &'static mut [Frame; FRAME_CAPACITY] {
    unsafe { &mut *addr_of_mut!(FRAMES) }
}

/// @returns the binding table, for reading
fn bindings() -> &'static [Binding] {
    unsafe { &*addr_of!(BINDINGS) }
}

/// @returns the binding table, for writing
fn bindings_mut() -> &'static mut [Binding; BINDING_CAPACITY] {
    unsafe { &mut *addr_of_mut!(BINDINGS) }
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

    /// Spend one step of the form's budget.
    ///
    /// @returns `Ok`, or `ERR_EVAL` when the budget is gone
    fn step(&mut self) -> Result<(), i32> {
        self.steps += 1;
        if self.steps > STEP_LIMIT {
            return Err(ERR_EVAL);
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
            return Err(ERR_EVAL);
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
                return Err(ERR_EVAL);
            }
            let mut at = frames()[scope as usize].head;
            while at != NO_FRAME {
                let binding = at as usize;
                if binding >= self.used_bindings as usize {
                    return Err(ERR_EVAL);
                }
                let bound = bindings()[binding];
                if arena.bytes_of(arena.get(bound.name)?)? == bytes {
                    return Ok(bound.value);
                }
                at = bound.next;
            }
            scope = frames()[scope as usize].parent;
        }
        Err(ERR_EVAL)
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
                return Err(ERR_EVAL);
            }
            let mut at = frames()[scope as usize].head;
            while at != NO_FRAME {
                let binding = at as usize;
                if binding >= self.used_bindings as usize {
                    return Err(ERR_EVAL);
                }
                if arena.bytes_of(arena.get(bindings()[binding].name)?)? == bytes {
                    bindings_mut()[binding].value = value;
                    return Ok(());
                }
                at = bindings()[binding].next;
            }
            scope = frames()[scope as usize].parent;
        }
        Err(ERR_EVAL)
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

    /// Evaluate one form in a frame.
    ///
    /// @param arena where values are built
    /// @param form the form to evaluate
    /// @param frame the frame its names resolve in
    /// @param depth how many calls deep it sits
    /// @returns the value's slot
    fn eval(&mut self, arena: &mut Arena, form: u32, frame: u32, depth: u32) -> Result<u32, i32> {
        if depth > MAX_DEPTH {
            return Err(ERR_EVAL);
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
                    return Err(ERR_EVAL);
                }
                Ok(items[1])
            }

            b"if" => {
                if items.len() < 3 || items.len() > 4 {
                    return Err(ERR_EVAL);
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
                    return Err(ERR_EVAL);
                }
                let target = arena.get(items[1])?;
                if target.tag == SYMBOL {
                    let value = self.eval(arena, items[2], frame, depth)?;
                    self.define(arena, frame, items[1], value)?;
                    return arena.nil();
                }
                if target.tag != CONS {
                    return Err(ERR_EVAL);
                }

                let mut target_items = [0u32; MAX_FORM];
                let signature = form_items(arena, items[1], &mut target_items)?;
                if signature == 0 {
                    return Err(ERR_EVAL);
                }
                let proc_name = arena.get(target_items[0])?;
                if proc_name.tag != SYMBOL {
                    return Err(ERR_EVAL);
                }
                for param in &target_items[1..signature] {
                    if arena.get(*param)?.tag != SYMBOL {
                        return Err(ERR_EVAL);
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
                    return Err(ERR_EVAL);
                }
                let target = arena.get(items[1])?;
                if target.tag != SYMBOL {
                    return Err(ERR_EVAL);
                }
                let value = self.eval(arena, items[2], frame, depth)?;
                self.assign(arena, items[1], value, frame)?;
                arena.nil()
            }

            b"lambda" => {
                if items.len() < 3 {
                    return Err(ERR_EVAL);
                }
                let params = arena.get(items[1])?;
                if params.tag != NIL && params.tag != CONS {
                    return Err(ERR_EVAL);
                }
                let mut param_items = [0u32; MAX_FORM];
                let count = form_items(arena, items[1], &mut param_items)?;
                for param in &param_items[..count] {
                    if arena.get(*param)?.tag != SYMBOL {
                        return Err(ERR_EVAL);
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
                    return Err(ERR_EVAL);
                }
                let bindings_form = arena.get(items[1])?;
                if bindings_form.tag == SYMBOL {
                    // Named let builds a procedure and calls it; it is not here yet.
                    return Err(ERR_EVAL);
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
                        return Err(ERR_EVAL);
                    }
                    // Each element is one binding, `(name init)`: exactly two.
                    let entry = arena.get(pair.head)?;
                    if entry.tag != CONS {
                        return Err(ERR_EVAL);
                    }
                    let key = arena.get(entry.head)?;
                    if key.tag != SYMBOL {
                        return Err(ERR_EVAL);
                    }
                    let init = arena.get(entry.tail)?;
                    if init.tag != CONS {
                        return Err(ERR_EVAL);
                    }
                    let more = arena.get(init.tail)?;
                    if more.tag != NIL {
                        return Err(ERR_EVAL);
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
                    return Err(ERR_EVAL);
                }
                let test = self.eval(arena, items[1], frame, depth)?;
                let pass = self.truthy(arena, test)?;
                if (name == b"when") == pass {
                    return self.body(arena, &items[2..], frame, depth);
                }
                arena.nil()
            }

            b"cond" => {
                for clause in &items[1..] {
                    let mut parts = [0u32; MAX_FORM];
                    let count = form_items(arena, *clause, &mut parts)?;
                    if count == 0 {
                        return Err(ERR_EVAL);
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

            _ => Err(ERR_EVAL),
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
            return Err(ERR_EVAL);
        }
        let slot = arena.get(proc)?;
        if slot.tag != PROCEDURE {
            return Err(ERR_EVAL);
        }
        if slot.value != 0 {
            return self.primitive(arena, slot.value, args);
        }

        let mut params = [0u32; MAX_FORM];
        let count = form_items(arena, slot.head, &mut params)?;
        if count != args.len() {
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
    fn primitive(&mut self, arena: &mut Arena, id: i64, args: &[u32]) -> Result<u32, i32> {
        let (min, max) = arity(id)?;
        if args.len() < min as usize || args.len() > max as usize {
            return Err(ERR_EVAL);
        }

        match id {
            ADD | MULTIPLY | SUBTRACT => {
                if args.is_empty() {
                    return arena.integer(if id == MULTIPLY { 1 } else { 0 });
                }

                // Integers stay exact; one real makes the whole fold real, as in
                // the prototype, where every number is a double.
                let first = number_of(arena, args[0])?;
                if id == SUBTRACT && args.len() == 1 {
                    return match first {
                        Num::Int(value) => arena.integer(value.checked_neg().ok_or(ERR_EVAL)?),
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
                    let next = number_of(arena, *arg)?;
                    let total = match real_total {
                        None => match next {
                            Num::Int(value) => {
                                int_total = if id == ADD {
                                    int_total.checked_add(value).ok_or(ERR_EVAL)?
                                } else if id == SUBTRACT {
                                    int_total.checked_sub(value).ok_or(ERR_EVAL)?
                                } else {
                                    int_total.checked_mul(value).ok_or(ERR_EVAL)?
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
                let mut total = number_of(arena, args[0])?.real();
                if args.len() == 1 {
                    if total == 0.0 {
                        return Err(ERR_EVAL);
                    }
                    return number(arena, 1.0 / total);
                }
                for arg in &args[1..] {
                    let divisor = number_of(arena, *arg)?.real();
                    if divisor == 0.0 {
                        return Err(ERR_EVAL);
                    }
                    total /= divisor;
                }
                number(arena, total)
            }

            QUOTIENT | REMAINDER | MODULO => {
                let dividend = number_of(arena, args[0])?.real();
                let divisor = number_of(arena, args[1])?.real();
                if divisor == 0.0 {
                    return Err(ERR_EVAL);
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

            ABS => match number_of(arena, args[0])? {
                Num::Int(value) => arena.integer(value.checked_abs().ok_or(ERR_EVAL)?),
                Num::Real(value) => number(arena, value.abs()),
            },

            MINIMUM | MAXIMUM => {
                let mut best = number_of(arena, args[0])?;
                for arg in &args[1..] {
                    let value = number_of(arena, *arg)?;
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
                let mut before = number_of(arena, args[0])?.real();
                for arg in &args[1..] {
                    let after = number_of(arena, *arg)?.real();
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

            ZERO => arena.boolean(number_of(arena, args[0])?.real() == 0.0),
            EVEN => arena.boolean(whole_of(arena, args[0])? % 2 == 0),
            ODD => arena.boolean(whole_of(arena, args[0])?.rem_euclid(2) == 1),
            NOT => {
                let truth = self.truthy(arena, args[0])?;
                arena.boolean(!truth)
            }

            CONS_CELL => {
                let tail = arena.get(args[1])?;
                if tail.tag != NIL && tail.tag != CONS {
                    return Err(ERR_EVAL);
                }
                arena.cons(args[0], args[1])
            }

            CAR => {
                let slot = arena.get(args[0])?;
                if slot.tag != CONS {
                    return Err(ERR_EVAL);
                }
                Ok(slot.head)
            }

            CDR => {
                let slot = arena.get(args[0])?;
                if slot.tag != CONS {
                    return Err(ERR_EVAL);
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
                        _ => return Err(ERR_EVAL),
                    }
                }
            }

            APPEND => {
                let mut items = [0u32; MAX_FORM * 4];
                let mut count = 0usize;
                for arg in args {
                    let slot = arena.get(*arg)?;
                    if slot.tag != NIL && slot.tag != CONS {
                        return Err(ERR_EVAL);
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
                        _ => return Err(ERR_EVAL),
                    }
                }
            }

            LIST_REF => {
                let mut cursor = args[0];
                let mut index = whole_of(arena, args[1])?;
                if index < 0 {
                    return Err(ERR_EVAL);
                }
                loop {
                    let cell = arena.get(cursor)?;
                    if cell.tag == NIL {
                        return Err(ERR_EVAL);
                    }
                    if cell.tag != CONS {
                        return Err(ERR_EVAL);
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

            _ => Err(ERR_EVAL),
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
            return Err(ERR_EVAL);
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

/// @param name a form's head
/// @returns whether the evaluator treats it as a special form
fn is_special(name: &[u8]) -> bool {
    matches!(
        name,
        b"quote"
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
        ADD | LIST | APPEND => Ok((0, ANY)),
        MULTIPLY => Ok((0, ANY)),
        SUBTRACT | DIVIDE | MINIMUM | MAXIMUM => Ok((1, ANY)),
        NUMERIC_EQUAL | LESS | GREATER | LESS_EQUAL | GREATER_EQUAL => Ok((1, ANY)),
        QUOTIENT | REMAINDER | MODULO | CONS_CELL | LIST_REF | EQ | EQUAL => Ok((2, 2)),
        ABS | ZERO | EVEN | ODD | NOT | CAR | CDR | LENGTH | REVERSE | NULL | PAIR | LIST_P
        | NUMBER_P | SYMBOL_P | BOOLEAN_P | STRING_P | CHAR_P | PROCEDURE_P => Ok((1, 1)),
        _ => Err(ERR_EVAL),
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
    let mut count = 0usize;
    let mut cursor = list;
    loop {
        let slot = arena.get(cursor)?;
        match slot.tag {
            CONS => {
                if count >= MAX_FORM {
                    return Err(ERR_FULL);
                }
                items[count] = slot.head;
                count += 1;
                cursor = slot.tail;
            }
            NIL => return Ok(count),
            _ => return Err(ERR_EVAL),
        }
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
/// @param value the value to read
/// @returns the number, or `ERR_EVAL` when it is something else
fn number_of(arena: &Arena, value: u32) -> Result<Num, i32> {
    let slot = arena.get(value)?;
    match slot.tag {
        INT => Ok(Num::Int(slot.value)),
        REAL => Ok(Num::Real(f64::from_bits(slot.value as u64))),
        _ => Err(ERR_EVAL),
    }
}

/// A value that has to be a whole number, as an index or a parity test needs.
///
/// @param arena where the value lives
/// @param value the value to read
/// @returns the number as an integer, or `ERR_EVAL` when it is not whole
fn whole_of(arena: &Arena, value: u32) -> Result<i64, i32> {
    match number_of(arena, value)? {
        Num::Int(value) => Ok(value),
        Num::Real(value) if is_whole(value) => Ok(value as i64),
        _ => Err(ERR_EVAL),
    }
}

/// Store a real: as an integer when it is whole and exact, so `(/ 4 2)` prints
/// `2` the way the prototype prints it.
///
/// @param arena where the value is built
/// @param value the real to store
/// @returns the value's slot, or `ERR_EVAL` when it has no finite form
fn number(arena: &mut Arena, value: f64) -> Result<u32, i32> {
    if !value.is_finite() {
        return Err(ERR_EVAL);
    }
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
