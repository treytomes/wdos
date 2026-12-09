/**
 * The evaluator: forms in, values out.
 *
 * A small Lisp with lexical scope, proper closures, the classic special forms
 * and a step/time budget so a runaway form cannot freeze the console. No macros
 * and no continuations, by design: this is the shell's language, not a Scheme.
 *
 * Ported from the Lisp environment in `~/projects/lexicon`
 * (`src/lib/lisp/interpreter.ts`), minus its turtle graphics, which a CP437
 * console has nowhere to draw. Everything else — the special forms, the
 * primitives, the error style — is that dialect.
 */

import {
  Env,
  LChar,
  LErrorObject,
  LSymbol,
  LispError,
  displayText,
  equal,
  isProcedure,
  isSymbol,
  isTruthy,
  repr,
} from './values.js';

/** @typedef {import('./values.js').Ctx} Ctx */
/** @typedef {import('./values.js').LispValue} LispValue */
/** @typedef {import('./values.js').LProcedure} LProcedure */
/** @typedef {import('./values.js').LPrimitive} LPrimitive */

/**
 * The special forms the evaluator recognises. The switch in `special()` must
 * answer every name here: they are two halves of one table, so a form cannot be
 * listed and unimplemented.
 */
const SPECIAL_FORM_NAMES = new Set([
  'quote',
  'quasiquote',
  'if',
  'define',
  'set!',
  'lambda',
  'let',
  'let*',
  'begin',
  'cond',
  'and',
  'or',
  'when',
  'unless',
  'do',
  'guard',
]);

/** How many steps one form may take before it is abandoned. */
const STEP_LIMIT = 2_000_000;

/** How long one form may take, in wall-clock milliseconds. */
const TIME_BUDGET_MS = 1500;

/** Every 1024 steps, one clock read: often enough to notice, cheap enough to ignore. */
const CLOCK_EVERY = 1024;

/**
 * A fresh budget for one form. The clock is injected so a pace can run a form
 * against a fake one.
 *
 * @param {object} [options] the budget to grant
 * @param {number} [options.stepLimit=STEP_LIMIT] steps the form may take
 * @param {number} [options.timeBudgetMs=TIME_BUDGET_MS] milliseconds the form may take
 * @param {() => number} [options.now] clock in milliseconds
 * @returns {Ctx} the budget
 */
export function createCtx({ stepLimit = STEP_LIMIT, timeBudgetMs = TIME_BUDGET_MS, now = () => Date.now() } = {}) {
  return { steps: 0, limit: stepLimit, out: [], deadline: now() + timeBudgetMs, clock: now };
}

/**
 * Spend one step, and refuse to spend more than the budget allows.
 *
 * @param {Ctx} ctx the form's budget
 * @returns {void}
 * @throws {LispError} when the step count or the clock has run out
 */
function tick(ctx) {
  ctx.steps += 1;
  if (ctx.steps > ctx.limit) throw new LispError('step limit exceeded: this form did not finish');
  if ((ctx.steps & (CLOCK_EVERY - 1)) === 0 && ctx.clock() > ctx.deadline) {
    throw new LispError('time limit exceeded: the form ran too long and was stopped');
  }
}

/**
 * The operand at a position in a form. Every special form checks its arity
 * first, so a missing operand is a mistake in that check rather than in the form
 * being evaluated.
 *
 * @param {LispValue[]} form the form being evaluated
 * @param {number} index the operand's position
 * @returns {LispValue} the operand
 * @throws {LispError} when the form has no such operand
 */
function operand(form, index) {
  const value = form[index];
  if (value === undefined) throw new LispError('missing operand');
  return value;
}

/**
 * Evaluate one form in an environment.
 *
 * @param {LispValue} form the form to evaluate
 * @param {Env} env the scope its names resolve in
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue} what it evaluates to
 * @throws {LispError} on an unbound name, a bad form or a failed primitive
 */
export function evaluate(form, env, ctx) {
  tick(ctx);
  if (form instanceof LSymbol) return env.get(form.name);
  if (!Array.isArray(form)) return form;
  if (form.length === 0) throw new LispError('cannot evaluate (): quote it');

  const head = form[0];
  if (head instanceof LSymbol && SPECIAL_FORM_NAMES.has(head.name)) {
    return special(head.name, form, env, ctx);
  }

  const proc = evaluate(operand(form, 0), env, ctx);
  /** @type {LispValue[]} */
  const args = [];
  for (const arg of form.slice(1)) args.push(evaluate(arg, env, ctx));
  return call(proc, args, ctx);
}

/**
 * Evaluate a sequence of forms, in order, answering the last.
 *
 * @param {LispValue[]} body the forms
 * @param {Env} env the scope they run in
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue} the last form's value, or `[]` for an empty body
 */
function evalBody(body, env, ctx) {
  /** @type {LispValue} */
  let result = [];
  for (const form of body) result = evaluate(form, env, ctx);
  return result;
}

/**
 * Run one special form. Names are checked against `SPECIAL_FORM_NAMES` before
 * this is called, so the default branch is unreachable and fails loudly if the
 * two drift apart.
 *
 * @param {string} name which form it is
 * @param {LispValue[]} form the whole form, head included
 * @param {Env} env the scope it runs in
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue} the form's value
 * @throws {LispError} when the form is malformed or its body fails
 */
function special(name, form, env, ctx) {
  switch (name) {
    case 'quote':
      if (form.length !== 2) throw new LispError('quote: expected 1 argument');
      return operand(form, 1);

    case 'quasiquote':
      if (form.length !== 2) throw new LispError('quasiquote: expected 1 argument');
      return quasi(operand(form, 1), env, ctx, 1);

    case 'if': {
      if (form.length < 3 || form.length > 4) throw new LispError('if: expected (if test then [else])');
      if (isTruthy(evaluate(operand(form, 1), env, ctx))) return evaluate(operand(form, 2), env, ctx);
      return form.length === 4 ? evaluate(operand(form, 3), env, ctx) : [];
    }

    case 'define': {
      if (form.length < 3) {
        throw new LispError('define: expected (define name value) or (define (name args...) body...)');
      }
      const target = operand(form, 1);
      if (target instanceof LSymbol) {
        const value = evaluate(operand(form, 2), env, ctx);
        env.define(target.name, value);
        return [];
      }
      if (!Array.isArray(target) || target.length === 0) {
        throw new LispError(`define: bad target: ${repr(target)}`);
      }
      const procName = target[0];
      if (!(procName instanceof LSymbol)) throw new LispError(`define: bad target: ${repr(target)}`);
      env.define(procName.name, {
        kind: 'procedure',
        name: procName.name,
        params: paramNames(target.slice(1), 'define'),
        body: form.slice(2),
        env,
      });
      return [];
    }

    case 'set!': {
      const target = form.length === 3 ? form[1] : undefined;
      if (!(target instanceof LSymbol)) throw new LispError('set!: expected (set! name value)');
      const value = evaluate(operand(form, 2), env, ctx);
      env.assign(target.name, value);
      return [];
    }

    case 'lambda': {
      const paramsForm = form.length >= 3 ? form[1] : undefined;
      if (!Array.isArray(paramsForm)) throw new LispError('lambda: expected (lambda (params...) body...)');
      return {
        kind: 'procedure',
        name: 'lambda',
        params: paramNames(paramsForm, 'lambda'),
        body: form.slice(2),
        env,
      };
    }

    case 'begin':
      return evalBody(form.slice(1), env, ctx);

    case 'let': {
      if (form.length < 3) throw new LispError('let: expected (let bindings body...)');
      const target = operand(form, 1);
      // Named let: (let loop ((i 0)) body...) builds a procedure and calls it.
      if (target instanceof LSymbol) {
        const bindings = operand(form, 2);
        if (!Array.isArray(bindings)) throw new LispError('let: expected a binding list');
        /** @type {string[]} */
        const names = [];
        /** @type {LispValue[]} */
        const values = [];
        for (const pair of bindings) {
          const [key, init] = binding(pair, 'let');
          names.push(key);
          values.push(evaluate(init, env, ctx));
        }
        const loopEnv = new Env(env);
        /** @type {LProcedure} */
        const proc = { kind: 'procedure', name: target.name, params: names, body: form.slice(3), env: loopEnv };
        loopEnv.define(target.name, proc);
        return callProcedure(proc, values, ctx);
      }
      if (!Array.isArray(target)) throw new LispError('let: expected a binding list');
      const inner = new Env(env);
      for (const pair of target) {
        const [key, init] = binding(pair, 'let');
        inner.define(key, evaluate(init, env, ctx));
      }
      return evalBody(form.slice(2), inner, ctx);
    }

    case 'let*': {
      const bindings = form.length >= 3 ? form[1] : undefined;
      if (!Array.isArray(bindings)) throw new LispError('let*: expected (let* bindings body...)');
      const inner = new Env(env);
      for (const pair of bindings) {
        const [key, init] = binding(pair, 'let*');
        inner.define(key, evaluate(init, inner, ctx));
      }
      return evalBody(form.slice(2), inner, ctx);
    }

    case 'cond': {
      for (const clause of form.slice(1)) {
        if (!Array.isArray(clause) || clause.length === 0) throw new LispError(`cond: bad clause: ${repr(clause)}`);
        const test = clause[0];
        if (test === undefined) throw new LispError(`cond: bad clause: ${repr(clause)}`);
        if (isSymbol(test, 'else')) return evalBody(clause.slice(1), env, ctx);
        const value = evaluate(test, env, ctx);
        if (isTruthy(value)) return clause.length === 1 ? value : evalBody(clause.slice(1), env, ctx);
      }
      return [];
    }

    case 'and': {
      /** @type {LispValue} */
      let result = true;
      for (const arg of form.slice(1)) {
        result = evaluate(arg, env, ctx);
        if (!isTruthy(result)) return false;
      }
      return result;
    }

    case 'or': {
      for (const arg of form.slice(1)) {
        const result = evaluate(arg, env, ctx);
        if (isTruthy(result)) return result;
      }
      return false;
    }

    case 'when':
    case 'unless': {
      if (form.length < 3) throw new LispError(`${name}: expected (${name} test body...)`);
      const pass = isTruthy(evaluate(operand(form, 1), env, ctx));
      if (name === 'when' ? pass : !pass) return evalBody(form.slice(2), env, ctx);
      return [];
    }

    case 'do': {
      if (form.length < 3) throw new LispError('do: expected (do (bindings...) (test result...) body...)');
      const specs = operand(form, 1);
      const test = operand(form, 2);
      if (!Array.isArray(specs) || !Array.isArray(test) || test.length === 0) throw new LispError('do: bad header');

      const loop = new Env(env);
      /** @type {string[]} */
      const names = [];
      for (const spec of specs) {
        if (!Array.isArray(spec) || spec.length < 2) throw new LispError(`do: bad binding: ${repr(spec)}`);
        const key = spec[0];
        if (!(key instanceof LSymbol)) throw new LispError(`do: bad binding: ${repr(spec)}`);
        loop.define(key.name, evaluate(operand(spec, 1), env, ctx));
        names.push(key.name);
      }

      for (;;) {
        tick(ctx);
        if (isTruthy(evaluate(operand(test, 0), loop, ctx))) {
          return test.length > 1 ? evalBody(test.slice(1), loop, ctx) : [];
        }
        evalBody(form.slice(3), loop, ctx);

        /** @type {LispValue[]} */
        const next = [];
        for (let index = 0; index < specs.length; index += 1) {
          const spec = specs[index];
          const defined = names[index];
          if (!Array.isArray(spec) || defined === undefined) throw new LispError('do: bad binding');
          next.push(spec.length > 2 ? evaluate(operand(spec, 2), loop, ctx) : loop.get(defined));
        }
        for (let index = 0; index < names.length; index += 1) {
          const key = names[index];
          const value = next[index];
          if (key === undefined || value === undefined) throw new LispError('do: bad binding');
          loop.assign(key, value);
        }
      }
    }

    case 'guard': {
      const spec = form.length >= 3 ? form[1] : undefined;
      const variable = Array.isArray(spec) ? spec[0] : undefined;
      if (!Array.isArray(spec) || !(variable instanceof LSymbol)) {
        throw new LispError('guard: expected (guard (var clauses...) body...)');
      }
      try {
        return evalBody(form.slice(2), env, ctx);
      } catch (error) {
        if (!(error instanceof LispError) || error.incomplete) throw error;
        const scope = new Env(env);
        scope.define(variable.name, new LErrorObject(error.message));
        const result = evalClauses(spec.slice(1), scope, ctx);
        if (result === NO_MATCH) throw error;
        return result;
      }
    }

    default:
      throw new LispError(`internal: unknown special form: ${name}`);
  }
}

/** A guard clause that matched nothing. */
const NO_MATCH = Symbol('no-match');

/**
 * Try a guard's clauses in order.
 *
 * @param {LispValue[]} clauses the clauses after the variable
 * @param {Env} env the scope holding the error object
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue | typeof NO_MATCH} the matching clause's value, or no match
 * @throws {LispError} when a clause is malformed
 */
function evalClauses(clauses, env, ctx) {
  for (const clause of clauses) {
    if (!Array.isArray(clause) || clause.length === 0) throw new LispError(`guard: bad clause: ${repr(clause)}`);
    const test = clause[0];
    if (test === undefined) throw new LispError(`guard: bad clause: ${repr(clause)}`);
    if (isSymbol(test, 'else')) return evalBody(clause.slice(1), env, ctx);
    if (isTruthy(evaluate(test, env, ctx))) return clause.length === 1 ? true : evalBody(clause.slice(1), env, ctx);
  }
  return NO_MATCH;
}

/**
 * A parameter list, as names.
 *
 * @param {LispValue[]} params the parameters as written
 * @param {string} who the form asking, for the error
 * @returns {string[]} their names
 * @throws {LispError} when one is not a symbol
 */
function paramNames(params, who) {
  /** @type {string[]} */
  const names = [];
  for (const param of params) {
    if (!(param instanceof LSymbol)) throw new LispError(`${who}: bad parameter: ${repr(param)}`);
    names.push(param.name);
  }
  return names;
}

/**
 * One `(name init)` binding.
 *
 * @param {LispValue} pair the binding as written
 * @param {string} who the form asking, for the error
 * @returns {[string, LispValue]} the name and the form that initialises it
 * @throws {LispError} when the binding is not a pair of a symbol and a form
 */
function binding(pair, who) {
  if (!Array.isArray(pair) || pair.length !== 2) throw new LispError(`${who}: bad binding: ${repr(pair)}`);
  const [key, init] = pair;
  if (!(key instanceof LSymbol) || init === undefined) throw new LispError(`${who}: bad binding: ${repr(pair)}`);
  return [key.name, init];
}

/**
 * Fill in a quasiquoted template: unquoted parts are evaluated, nested quoting
 * is kept one level deeper, and splicing splices.
 *
 * @param {LispValue} form the template
 * @param {Env} env the scope the unquoted parts run in
 * @param {Ctx} ctx the form's budget
 * @param {number} depth how many quasiquotes deep the template is
 * @returns {LispValue} the template with its unquoted parts filled in
 * @throws {LispError} when splicing is given something that is not a list
 */
function quasi(form, env, ctx, depth) {
  if (!Array.isArray(form)) return form;
  const head = form[0];
  if (form.length === 2 && isSymbol(head, 'unquote')) {
    const body = operand(form, 1);
    return depth === 1 ? evaluate(body, env, ctx) : [head, quasi(body, env, ctx, depth - 1)];
  }
  if (form.length === 2 && isSymbol(head, 'quasiquote')) {
    return [head, quasi(operand(form, 1), env, ctx, depth + 1)];
  }

  /** @type {LispValue[]} */
  const out = [];
  for (const item of form) {
    const spliced = depth === 1 && Array.isArray(item) && item.length === 2 && isSymbol(item[0], 'unquote-splicing');
    if (spliced) {
      const value = evaluate(operand(item, 1), env, ctx);
      if (!Array.isArray(value)) throw new LispError(`unquote-splicing: not a list: ${repr(value)}`);
      out.push(...value);
      continue;
    }
    out.push(quasi(item, env, ctx, depth));
  }
  return out;
}

/**
 * Call a value: a primitive by arity, a closure by binding its parameters.
 *
 * @param {LispValue} proc the value being called
 * @param {LispValue[]} args the evaluated arguments
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue} the call's value
 * @throws {LispError} when the value is not callable or the arity does not fit
 */
function call(proc, args, ctx) {
  if (isProcedure(proc)) {
    if (proc.kind === 'primitive') {
      if (args.length < proc.min || args.length > proc.max) {
        const want = proc.min === proc.max ? String(proc.min) : `${proc.min}..${proc.max === Infinity ? 'n' : proc.max}`;
        throw new LispError(`${proc.name}: expected ${want} arguments, got ${args.length}`);
      }
      tick(ctx);
      return proc.fn(args, ctx);
    }
    return callProcedure(proc, args, ctx);
  }
  if (Array.isArray(proc) && proc.length === 0) {
    throw new LispError(
      'not a procedure: () — an extra pair of parentheses around body forms is a call, not a sequence',
    );
  }
  throw new LispError(`not a procedure: ${repr(proc)}`);
}

/**
 * Run a closure's body in a scope holding its parameters.
 *
 * @param {LProcedure} proc the closure to run
 * @param {LispValue[]} args the arguments
 * @param {Ctx} ctx the form's budget
 * @returns {LispValue} the body's last value
 * @throws {LispError} when the argument count does not match
 */
function callProcedure(proc, args, ctx) {
  if (args.length !== proc.params.length) {
    throw new LispError(`${proc.name}: expected ${proc.params.length} arguments, got ${args.length}`);
  }
  const scope = new Env(proc.env);
  proc.params.forEach((param, index) => {
    const value = args[index];
    if (value === undefined) throw new LispError(`${proc.name}: missing argument ${index + 1}`);
    scope.define(param, value);
  });
  return evalBody(proc.body, scope, ctx);
}

/* ---------------------------------------------------------------- coercion */

/**
 * A value that has to be a number.
 *
 * @param {LispValue | undefined} value the value to check
 * @param {string} who the primitive asking, for the error
 * @returns {number} the number
 * @throws {LispError} when it is not one
 */
function num(value, who) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new LispError(`${who}: not a number: ${value === undefined ? 'nothing' : repr(value)}`);
  }
  return value;
}

/**
 * A run of arguments, all numbers.
 *
 * @param {LispValue[]} args the arguments
 * @param {string} who the primitive asking, for the error
 * @returns {number[]} the numbers
 * @throws {LispError} when one is not a number
 */
function nums(args, who) {
  return args.map((arg) => num(arg, who));
}

/**
 * Fold a run of arguments into one number, the way `+` and `*` do.
 *
 * @param {LispValue[]} args the arguments
 * @param {string} who the primitive asking, for the error
 * @param {number} start the value to start from
 * @param {(total: number, value: number) => number} step how one value joins the total
 * @returns {number} the total
 * @throws {LispError} when an argument is not a number
 */
function foldNumbers(args, who, start, step) {
  let total = start;
  for (const arg of args) total = step(total, num(arg, who));
  return total;
}

/**
 * The first number of a run a primitive cannot be called without.
 *
 * @param {number[]} values the numbers, already checked
 * @param {string} who the primitive asking, for the error
 * @returns {number} the first one
 * @throws {LispError} when the run is empty
 */
function head(values, who) {
  const first = values[0];
  if (first === undefined) throw new LispError(`${who}: expected at least 1 argument`);
  return first;
}

/**
 * A value that has to be a list.
 *
 * @param {LispValue | undefined} value the value to check
 * @param {string} who the primitive asking, for the error
 * @returns {LispValue[]} the list
 * @throws {LispError} when it is not one
 */
function listOf(value, who) {
  if (!Array.isArray(value)) {
    throw new LispError(`${who}: not a list: ${value === undefined ? 'nothing' : repr(value)}`);
  }
  return value;
}

/**
 * A value that has to be a string.
 *
 * @param {LispValue | undefined} value the value to check
 * @param {string} who the primitive asking, for the error
 * @returns {string} the string
 * @throws {LispError} when it is not one
 */
function textOf(value, who) {
  if (typeof value !== 'string') {
    throw new LispError(`${who}: not a string: ${value === undefined ? 'nothing' : repr(value)}`);
  }
  return value;
}

/* -------------------------------------------------------------- primitives */

/**
 * The environment every session starts in: arithmetic, comparison, lists,
 * strings, characters and output. There are no turtle or file primitives here;
 * a console has nowhere to draw a turtle, and files wait for ABI v5.
 *
 * @returns {Env} a fresh global scope
 */
export function createBaseEnv() {
  const env = new Env();

  /**
   * Bind one primitive and its arity.
   *
   * @param {string} name the name a program calls it by
   * @param {number} min fewest arguments it accepts
   * @param {number} max most arguments it accepts
   * @param {LPrimitive['fn']} fn what it does
   * @returns {void}
   */
  const def = (name, min, max, fn) => {
    env.define(name, { kind: 'primitive', name, min, max, fn });
  };

  // Numbers
  def('+', 0, Infinity, (args) => foldNumbers(args, '+', 0, (total, value) => total + value));
  def('*', 0, Infinity, (args) => foldNumbers(args, '*', 1, (total, value) => total * value));
  def('-', 1, Infinity, (args) => {
    const values = nums(args, '-');
    const first = head(values, '-');
    return values.length === 1 ? -first : values.slice(1).reduce((acc, value) => acc - value, first);
  });
  def('/', 1, Infinity, (args) => {
    const values = nums(args, '/');
    const first = head(values, '/');
    if (values.length === 1) {
      if (first === 0) throw new LispError('division by zero');
      return 1 / first;
    }
    return values.slice(1).reduce((acc, value) => {
      if (value === 0) throw new LispError('division by zero');
      return acc / value;
    }, first);
  });
  def('quotient', 2, 2, (args) => {
    const divisor = num(args[1], 'quotient');
    if (divisor === 0) throw new LispError('quotient: division by zero');
    return Math.trunc(num(args[0], 'quotient') / divisor);
  });
  def('remainder', 2, 2, (args) => {
    const divisor = num(args[1], 'remainder');
    if (divisor === 0) throw new LispError('remainder: division by zero');
    return num(args[0], 'remainder') % divisor;
  });
  def('modulo', 2, 2, (args) => {
    const divisor = num(args[1], 'modulo');
    if (divisor === 0) throw new LispError('modulo: division by zero');
    return ((num(args[0], 'modulo') % divisor) + divisor) % divisor;
  });
  def('abs', 1, 1, (args) => Math.abs(num(args[0], 'abs')));
  def('min', 1, Infinity, (args) => Math.min(...nums(args, 'min')));
  def('max', 1, Infinity, (args) => Math.max(...nums(args, 'max')));
  def('expt', 2, 2, (args) => {
    const value = num(args[0], 'expt') ** num(args[1], 'expt');
    if (Number.isNaN(value)) throw new LispError('expt: result is not a real number');
    return value;
  });
  def('sqrt', 1, 1, (args) => {
    const value = num(args[0], 'sqrt');
    if (value < 0) throw new LispError(`sqrt: negative number: ${repr(value)}`);
    return Math.sqrt(value);
  });
  def('floor', 1, 1, (args) => Math.floor(num(args[0], 'floor')));
  def('ceiling', 1, 1, (args) => Math.ceil(num(args[0], 'ceiling')));
  def('round', 1, 1, (args) => Math.round(num(args[0], 'round')));

  /**
   * Bind a comparison that holds between every neighbouring pair.
   *
   * @param {string} name the name a program calls it by
   * @param {(a: number, b: number) => boolean} test how two neighbours compare
   * @returns {void}
   */
  const compare = (name, test) =>
    def(name, 1, Infinity, (args) => {
      const values = nums(args, name);
      for (let index = 1; index < values.length; index += 1) {
        const before = values[index - 1];
        const after = values[index];
        if (before === undefined || after === undefined) return false;
        if (!test(before, after)) return false;
      }
      return true;
    });
  compare('=', (a, b) => a === b);
  compare('<', (a, b) => a < b);
  compare('>', (a, b) => a > b);
  compare('<=', (a, b) => a <= b);
  compare('>=', (a, b) => a >= b);

  def('zero?', 1, 1, (args) => num(args[0], 'zero?') === 0);
  def('even?', 1, 1, (args) => {
    const value = num(args[0], 'even?');
    if (!Number.isInteger(value)) throw new LispError(`even?: not an integer: ${repr(value)}`);
    return value % 2 === 0;
  });
  def('odd?', 1, 1, (args) => {
    const value = num(args[0], 'odd?');
    if (!Number.isInteger(value)) throw new LispError(`odd?: not an integer: ${repr(value)}`);
    return Math.abs(value % 2) === 1;
  });
  def('number?', 1, 1, (args) => typeof args[0] === 'number');
  def('integer?', 1, 1, (args) => typeof args[0] === 'number' && Number.isInteger(args[0]));

  // Predicates and equality
  def('string?', 1, 1, (args) => typeof args[0] === 'string');
  def('symbol?', 1, 1, (args) => args[0] instanceof LSymbol);
  def('char?', 1, 1, (args) => args[0] instanceof LChar);
  def('char=?', 2, 2, (args) => {
    const a = args[0];
    const b = args[1];
    if (!(a instanceof LChar)) {
      throw new LispError(`char=?: not a character: ${a === undefined ? 'nothing' : repr(a)}`);
    }
    if (!(b instanceof LChar)) {
      throw new LispError(`char=?: not a character: ${b === undefined ? 'nothing' : repr(b)}`);
    }
    return a.value === b.value;
  });
  def('boolean?', 1, 1, (args) => typeof args[0] === 'boolean');
  def('procedure?', 1, 1, (args) => args[0] !== undefined && isProcedure(args[0]));
  def('list?', 1, 1, (args) => Array.isArray(args[0]));
  def('pair?', 1, 1, (args) => Array.isArray(args[0]) && args[0].length > 0);
  def('null?', 1, 1, (args) => Array.isArray(args[0]) && args[0].length === 0);
  def('not', 1, 1, (args) => !isTruthy(args[0] ?? true));
  def('eq?', 2, 2, (args) => {
    const a = args[0];
    const b = args[1];
    if (a instanceof LSymbol && b instanceof LSymbol) return a.name === b.name;
    if (a instanceof LChar && b instanceof LChar) return a.value === b.value;
    if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b);
    return a === b;
  });
  def('equal?', 2, 2, (args) => equal(args[0], args[1]));

  // Lists
  def('list', 0, Infinity, (args) => args);
  def('cons', 2, 2, (args) => [args[0] ?? [], ...listOf(args[1], 'cons')]);
  def('car', 1, 1, (args) => {
    const list = listOf(args[0], 'car');
    if (list.length === 0) throw new LispError('car: empty list');
    return list[0] ?? [];
  });
  def('cdr', 1, 1, (args) => {
    const list = listOf(args[0], 'cdr');
    if (list.length === 0) throw new LispError('cdr: empty list');
    return list.slice(1);
  });
  def('cadr', 1, 1, (args) => {
    const list = listOf(args[0], 'cadr');
    if (list.length < 2) throw new LispError('cadr: list too short');
    return list[1] ?? [];
  });
  def('caddr', 1, 1, (args) => {
    const list = listOf(args[0], 'caddr');
    if (list.length < 3) throw new LispError('caddr: list too short');
    return list[2] ?? [];
  });
  def('length', 1, 1, (args) => listOf(args[0], 'length').length);
  def('append', 0, Infinity, (args) => {
    /** @type {LispValue[]} */
    const out = [];
    for (const arg of args) out.push(...listOf(arg, 'append'));
    return out;
  });
  def('reverse', 1, 1, (args) => [...listOf(args[0], 'reverse')].reverse());
  def('list-ref', 2, 2, (args) => {
    const list = listOf(args[0], 'list-ref');
    const index = num(args[1], 'list-ref');
    if (!Number.isInteger(index) || index < 0 || index >= list.length) {
      throw new LispError(`list-ref: index ${repr(index)} out of range`);
    }
    return list[index] ?? [];
  });
  def('member', 2, 2, (args) => {
    const list = listOf(args[1], 'member');
    const index = list.findIndex((item) => equal(item, args[0]));
    return index === -1 ? false : list.slice(index);
  });
  def('map', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    return listOf(args[1], 'map').map((item) => call(proc, [item], ctx));
  });
  def('for-each', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    for (const item of listOf(args[1], 'for-each')) call(proc, [item], ctx);
    return [];
  });
  def('filter', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    return listOf(args[1], 'filter').filter((item) => isTruthy(call(proc, [item], ctx)));
  });
  def('remove', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    return listOf(args[1], 'remove').filter((item) => !isTruthy(call(proc, [item], ctx)));
  });
  def('delete', 2, 2, (args) => listOf(args[1], 'delete').filter((item) => !equal(item, args[0])));
  def('fold', 3, 3, (args, ctx) => {
    const proc = args[0] ?? [];
    /** @type {LispValue} */
    let acc = args[1] ?? [];
    for (const item of listOf(args[2], 'fold')) acc = call(proc, [item, acc], ctx);
    return acc;
  });
  def('iota', 1, 3, (args) => {
    const values = nums(args, 'iota');
    const start = values.length === 1 ? 0 : head(values, 'iota');
    const end = values.length === 1 ? head(values, 'iota') : values[1] ?? 0;
    const step = values.length === 3 ? values[2] ?? 1 : 1;
    if (step === 0) throw new LispError('iota: step cannot be zero');
    /** @type {LispValue[]} */
    const out = [];
    for (let value = start; step > 0 ? value < end : value > end; value += step) {
      // The evaluator's budget cannot see inside a primitive, so cap the one
      // primitive that can build an arbitrary amount of list from tiny input.
      if (out.length >= 1_000_000) throw new LispError('iota: too many items');
      out.push(value);
    }
    return out;
  });
  def('sort', 2, 2, (args, ctx) => {
    // (sort list proc), as in the cog-lisp dialect.
    const list = [...listOf(args[0], 'sort')];
    const proc = args[1] ?? [];
    return list.sort((a, b) => {
      const before = isTruthy(call(proc, [a, b], ctx));
      const after = isTruthy(call(proc, [b, a], ctx));
      if (before && !after) return -1;
      if (after && !before) return 1;
      return 0;
    });
  });
  def('find', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    const hit = listOf(args[1], 'find').find((item) => isTruthy(call(proc, [item], ctx)));
    return hit === undefined ? false : hit;
  });
  def('any', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    return listOf(args[1], 'any').some((item) => isTruthy(call(proc, [item], ctx)));
  });
  def('every', 2, 2, (args, ctx) => {
    const proc = args[0] ?? [];
    return listOf(args[1], 'every').every((item) => isTruthy(call(proc, [item], ctx)));
  });
  def('apply', 2, 2, (args, ctx) => call(args[0] ?? [], listOf(args[1], 'apply'), ctx));

  // Strings and characters
  def('char->integer', 1, 1, (args) => {
    const value = args[0];
    if (!(value instanceof LChar)) {
      throw new LispError(`char->integer: not a character: ${value === undefined ? 'nothing' : repr(value)}`);
    }
    return value.value.codePointAt(0) ?? 0;
  });
  def('integer->char', 1, 1, (args) => {
    const value = num(args[0], 'integer->char');
    if (!Number.isInteger(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
      throw new LispError(`integer->char: not a character code: ${repr(value)}`);
    }
    return new LChar(String.fromCodePoint(value));
  });
  def('string-append', 0, Infinity, (args) => args.map((arg) => textOf(arg, 'string-append')).join(''));
  def('string=?', 2, 2, (args) => textOf(args[0], 'string=?') === textOf(args[1], 'string=?'));
  def('string-length', 1, 1, (args) => [...textOf(args[0], 'string-length')].length);
  def('substring', 2, 3, (args) => {
    const chars = [...textOf(args[0], 'substring')];
    const start = num(args[1], 'substring');
    const end = args.length === 3 ? num(args[2], 'substring') : chars.length;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > chars.length || start > end) {
      throw new LispError(`substring: bad range ${start}..${end}`);
    }
    return chars.slice(start, end).join('');
  });
  def('string-upcase', 1, 1, (args) => textOf(args[0], 'string-upcase').toUpperCase());
  def('string-downcase', 1, 1, (args) => textOf(args[0], 'string-downcase').toLowerCase());
  def('string-split', 1, 2, (args) => {
    const text = textOf(args[0], 'string-split');
    if (args.length === 1) return text.split(/\s+/u).filter(Boolean);
    const separator = args[1];
    const by = separator instanceof LChar ? separator.value : textOf(separator, 'string-split');
    return text.split(by);
  });
  def('string-join', 1, 2, (args) => {
    const parts = listOf(args[0], 'string-join').map((item) => textOf(item, 'string-join'));
    const separator = args.length === 2 ? textOf(args[1], 'string-join') : '';
    return parts.join(separator);
  });
  def('string->number', 1, 1, (args) => {
    const raw = textOf(args[0], 'string->number').trim();
    if (raw === '') return false;
    const value = Number(raw);
    return Number.isFinite(value) ? value : false;
  });
  def('number->string', 1, 1, (args) => String(num(args[0], 'number->string')));
  def('string-ref', 2, 2, (args) => {
    const chars = [...textOf(args[0], 'string-ref')];
    const index = num(args[1], 'string-ref');
    if (!Number.isInteger(index) || index < 0 || index >= chars.length) {
      throw new LispError(`string-ref: index ${repr(index)} out of range`);
    }
    return new LChar(chars[index] ?? '');
  });
  def('string->symbol', 1, 1, (args) => new LSymbol(textOf(args[0], 'string->symbol')));
  def('symbol->string', 1, 1, (args) => {
    const value = args[0];
    if (!(value instanceof LSymbol)) throw new LispError(`symbol->string: not a symbol: ${repr(value ?? [])}`);
    return value.name;
  });
  def('string', 0, Infinity, (args) =>
    args
      .map((arg) => {
        if (!(arg instanceof LChar)) throw new LispError(`string: not a character: ${repr(arg)}`);
        return arg.value;
      })
      .join(''),
  );

  // Output and errors
  def('display', 1, 1, (args, ctx) => {
    ctx.out.push(displayText(args[0] ?? []));
    return [];
  });
  // `/bin/echo.lisp` writes through the current output, so a redirect keeps
  // working; this is the same line for a machine with no `/bin`, and the answer
  // a write that worked gives.
  def('echo', 1, 1, (args, ctx) => {
    ctx.out.push(displayText(args[0] ?? []));
    return true;
  });
  def('write', 1, 1, (args, ctx) => {
    ctx.out.push(repr(args[0] ?? []));
    return [];
  });
  def('newline', 0, 0, (_args, ctx) => {
    ctx.out.push('');
    return [];
  });
  def('error', 1, Infinity, (args) => {
    throw new LispError(args.map((arg) => displayText(arg)).join(' '));
  });
  def('error-object-message', 1, 1, (args) => {
    const value = args[0];
    if (!(value instanceof LErrorObject)) {
      throw new LispError(`error-object-message: not an error: ${repr(value ?? [])}`);
    }
    return value.message;
  });

  return env;
}
