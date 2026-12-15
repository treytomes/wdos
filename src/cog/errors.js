/**
 * What the reference evaluator throws in JavaScript, and why.
 *
 * Two different things travel as JavaScript exceptions here, and they must not
 * be confused:
 *
 * - A {@link CogError} is a primitive saying it failed. It never reaches a Lisp
 *   program as an exception: the evaluator catches it where the primitive was
 *   called and *raises* a condition there, so handlers run before anything
 *   unwinds — which is what makes restarts work.
 * - A {@link Transfer} is control leaving Lisp frames on purpose: a `guard`
 *   clause chosen, a restart invoked, an unhandled condition reaching the top,
 *   `exit`. JavaScript's unwinding is the unwinding, so `dynamic-wind` is a
 *   `finally`.
 */

/** @typedef {import('./values.js').Value} Value */

/** A primitive's failure, in cog-lisp's words. */
export class CogError extends Error {
  /**
   * @param {string} message what `error-object-message` will answer
   * @param {string} [kind] the cog-lisp condition class (`LispError` unless said)
   * @param {Value[]} [irritants] what `error-object-irritants` will answer
   */
  constructor(message, kind = 'LispError', irritants = []) {
    super(message);
    this.kind = kind;
    this.irritants = irritants;
    /** for a read error: whether more input could finish the datum */
    this.incomplete = false;
  }
}

/** The common class of control transfers; never a failure in itself. */
export class Transfer {}

/** A `guard` clause matched: unwind to that `guard` and run the clause. */
export class GuardUnwind extends Transfer {
  /**
   * @param {object} token the guard it belongs to
   * @param {number} clause which clause matched
   * @param {Value} test what the clause's test answered, for `=>`
   */
  constructor(token, clause, test) {
    super();
    this.token = token;
    this.clause = clause;
    this.test = test;
  }
}

/** A restart was invoked: unwind to its `restart-case`. */
export class RestartUnwind extends Transfer {
  /**
   * @param {object} token the restart-case it belongs to
   * @param {number} index which of its restarts
   * @param {Value[]} args what the restart was given
   */
  constructor(token, index, args) {
    super();
    this.token = token;
    this.index = index;
    this.args = args;
  }
}

/** A condition no handler took. The top level reports it. */
export class Uncaught extends Transfer {
  /**
   * @param {Value} payload what was raised
   * @param {string[]} [restarts] the names of the restarts active where it was raised,
   *   innermost first, which a REPL reports beside the error
   */
  constructor(payload, restarts = []) {
    super();
    this.payload = payload;
    this.restarts = restarts;
  }
}

/** `(exit)`: the program ends with a status. */
export class Exit extends Transfer {
  /** @param {number} status the exit status */
  constructor(status) {
    super();
    this.status = status;
  }
}

/** `(reboot)`: the machine stops so that the page that booted it boots another. */
export class Reboot extends Transfer {}

/**
 * A file call the host has not answered yet. The host's evaluator cannot wait
 * inside a form, so this stops the whole line; the kernel runs the line again
 * once the call has answered, and the line's file calls replay from a log
 * (`src/cog/system.js`). No Lisp handler sees it.
 */
export class Pending extends Transfer {}

/**
 * The running form went past the deadline its host gave it
 * (`Interpreter#deadline`). Like `exit`, no Lisp handler can catch it, so a
 * loop that guards every error still stops; `dynamic-wind`'s afters still run.
 */
export class Interrupt extends Transfer {
  /** @param {string} [reason] why the computation stopped */
  constructor(reason = 'interrupted: the form ran past its time budget') { super(); this.reason = reason; }
}
