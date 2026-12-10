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
  /** @param {Value} payload what was raised */
  constructor(payload) {
    super();
    this.payload = payload;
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
