/** Explicit generated-host native-Promise jobs. No timers, polling, cancellation,
 * VM suspension or platform authority. Values travel inside private receipts so
 * arbitrary data/then getters are never accidentally assimilated by Promise. */
const NativePromise = Promise;
const nativeThen = Promise.prototype.then;
const creationKey = Symbol('host-js native job construction');
/** @typedef {{readonly value:any}} Receipt */
/** @type {WeakMap<object,Promise<Receipt>>} */
const states = new WeakMap();
class Job {
  /** @param {Promise<Receipt>} promise @param {symbol} key */
  constructor(promise, key) {
    if (key !== creationKey) throw new TypeError('host-js: private native job constructor');
    // A job is deliberately not a native thenable. Only explicit operations join it.
    Object.defineProperty(this, 'then', { value: undefined });
    states.set(this, promise);
    Object.freeze(this);
    // Internal failures stay observable to explicit consumers without producing
    // stray unhandled-rejection events for ignored opaque intermediate jobs.
    Reflect.apply(nativeThen, promise, [() => {}, () => {}]);
  }
}
/** @param {any} value @returns {Receipt} */
function receipt(value) {
  const box = Object.create(null);
  Object.defineProperties(box, { value: { value, enumerable: true }, then: { value: undefined } });
  return Object.freeze(box);
}
/** @param {any} job @returns {Promise<Receipt>} */
function state(job) {
  const promise = states.get(job);
  if (!promise) throw new TypeError('host-js: expected native job');
  return promise;
}
/** @param {any} value */
export function isJob(value) { return states.has(value); }
/** @param {any} value */
export function data(value) { return new Job(NativePromise.resolve(receipt(value)), creationKey); }
/** @param {any} error */
function failure(error) { return new Job(NativePromise.reject(error), creationKey); }
/** @param {any} value @param {any} output @returns {Receipt|Promise<Receipt>} */
function continuation(value, output) {
  if (isJob(value)) {
    if (value === output) throw new TypeError('host-js: cyclic job continuation');
    return state(value);
  }
  return receipt(value);
}
/** Issue one explicitly promise-returning operation now. Non-native thenables,
 * plain sync returns and proxy promises refuse without inspecting their `then`.
 * @param {Function} fn @param {any[]} args */
export function call(fn, args) {
  try {
    const result = Reflect.apply(fn, undefined, args);
    const promise = /** @type {Promise<Receipt>} */(Reflect.apply(nativeThen, result, [receipt]));
    return new Job(promise, creationKey);
  } catch (error) { return failure(error); }
}
/** One explicit native await, boxing in the same async frame to avoid a second
 * result assimilation. Native await handles sync values and thenables exactly
 * once; ordinary calls and private job joins keep their distinct contracts.
 * @param {Function} fn @param {any[]} args */
export function awaitCall(fn, args) {
  const run = async () => receipt(await Reflect.apply(fn, undefined, args));
  return new Job(run(), creationKey);
}
/** Capture a synchronous generated thunk/refusal; explicit returned jobs join,
 * all other results (including supplied promises) remain data.
 * @param {(fn:Function,args:any[])=>any} invoke @param {Function} fn */
export function attempt(invoke, fn) {
  try { const value = invoke(fn, []); return isJob(value) ? value : data(value); }
  catch (error) { return failure(error); }
}
/** @param {(fn:Function,args:any[])=>any} invoke @param {any} job @param {Function} fn */
export function chain(invoke, job, fn) {
  /** @type {Job|undefined} */ let output;
  const promise = /** @type {Promise<Receipt>} */(Reflect.apply(nativeThen, state(job), [
    (/** @type {Receipt} */box) => continuation(invoke(fn, [box.value]), output),
  ]));
  output = new Job(promise, creationKey);return output;
}
/** @param {(fn:Function,args:any[])=>any} invoke @param {any} job @param {Function} fn */
export function recover(invoke, job, fn) {
  /** @type {Job|undefined} */ let output;
  const promise = /** @type {Promise<Receipt>} */(Reflect.apply(nativeThen, state(job), [
    (/** @type {Receipt} */box) => box,
    (/** @type {any} */error) => continuation(invoke(fn, [error]), output),
  ]));
  output = new Job(promise, creationKey);return output;
}
/** Explicit sequential native iterable ownership. Only returned private jobs
 * join; all other callback results remain ignored data. Native for-of supplies
 * iterator-close/refusal precedence across callback execution and job rejection.
 * @param {(fn:Function,args:any[])=>any} invoke @param {Iterable<any>} items @param {Function} fn */
export function each(invoke, items, fn) {
  /** @type {Job|undefined} */let output;
  const run = async () => {
    for (const item of items) {
      const result = invoke(fn, [item]);
      if (isJob(result)) {
        if (result === output) throw new TypeError('host-js: cyclic job iteration');
        await state(result);
      }
    }
    return receipt(undefined);
  };
  output = new Job(run(), creationKey);
  return output;
}
/** Cleanup waits only for an explicit returned job. Its refusal replaces the
 * pending result/refusal; ordinary data returns are ignored and never awaited.
 * @param {(fn:Function,args:any[])=>any} invoke @param {any} job @param {Function} fn */
export function finalize(invoke, job, fn) {
  /** @type {Job|undefined} */ let output;
  /** @param {Receipt|undefined} box @param {boolean} failed @param {any} error */
  const finish = (box, failed, error) => {
    const after = continuation(invoke(fn, []), output);
    return Reflect.apply(nativeThen, NativePromise.resolve(after), [() => {
      if (failed) throw error;
      return box;
    }]);
  };
  const promise = /** @type {Promise<Receipt>} */(Reflect.apply(nativeThen, state(job), [
    (/** @type {Receipt} */box) => finish(box, false, undefined),
    (/** @type {any} */error) => finish(undefined, true, error),
  ]));
  output = new Job(promise, creationKey);return output;
}
/** JS-only explicit boundary: native Promise of a frozen null-prototype receipt,
 * not Promise of arbitrary data (which would assimilate a data thenable).
 * @param {any} job @returns {Promise<Receipt>} */
export function result(job) { return state(job); }
