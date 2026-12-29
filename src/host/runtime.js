/** Initial generated-host runtime/interop bootstrap. No DOM, VM or activation. */
import { MString, Values, Pair, NIL, list as referenceList, listItems } from '../cog/values.js';
import * as numeric from './numeric.js';
export * from './numeric.js';
import * as jobs from './jobs.js';
export const unassigned = Symbol('host-js unassigned');
export const unspecified = Symbol('host-js unspecified');
export const nil = NIL;
/** @param {any} value */
export function value(value) {
  if (value === unassigned) throw new ReferenceError('host-js: unassigned binding');
  return value;
}
/** @param {number} actual @param {number} expected */
export function arity(actual, expected) {
  if (actual !== expected) throw new TypeError('host-js: procedure arity');
}
/** Rest procedures still require every fixed argument. @param {number} actual @param {number} minimum */
export function minArity(actual, minimum) {
  if (actual < minimum) throw new TypeError('host-js: procedure arity');
}
/** @type {WeakMap<Function,Function>} */
const bodies = new WeakMap();
// These trusted interop operations return data, not asynchronous jobs. In
// particular a property read must not inspect an arbitrary value's `then`.
/** @type {WeakSet<Function>} */
const dataResults = new WeakSet([hostGet, hostObject, hostFreeze, hostBindMethod, hostBindDataMethod, hostMap, hostCallback,
  hostArray, hostIndex, hostDataView, hostApplyData, hostMath, hostArrayCopy, hostEach, hostTextEncoder,
  hostObjectCopy, hostEntries, hostSet, hostJson, hostJsonParse, hostTextDecoder, hostByteBuffer, hostErrorMessage, hostErrorIs,
  hostUnpack, hostNativeBoolean, hostBitOr, hostErrorValue, hostOptionalDataCall, hostConstructData, hostNativeSet,
  hostNullish, hostRegExp, hostSetCollection, hostNativeString, hostBindSpreadDataMethod, hostBtoa, hostAtob,
  hostDivide, hostUndefinedValue, hostNativeArray, hostArrayPrepend, hostNamedCallback,
  hostObjectKeys, hostNativeByteArray, hostCrypto, hostMultiply,
  hostAbortController, hostTimeout, hostClearTimeout, hostURL, hostNumberValue, hostThrow, hostNativePromise, hostTryData,
  values, list, cons, car, cdr, setCar, setCdr, dynamicWind,
  hostJobData, hostJobCall, hostJobAttempt, hostJobThen, hostJobCatch, hostJobFinally, hostJobIs, hostJobEach, hostJobAwaitCall,
  ...Object.values(numeric)]);
class TailCall {
  /** @param {Function} fn @param {any[]} args */
  constructor(fn, args) { this.fn = fn; this.args = args; }
}
/** @param {Function} body @returns {(...args:any[])=>any} */
export function procedure(body) {
  const fn = (/** @type {any[]} */ ...args) => invoke(fn, args);
  bodies.set(fn, body);
  return fn;
}
/** @param {Function} fn @param {any[]} args */
export function tail(fn, args) { return new TailCall(fn, args); }
/** Canonical cog-lisp multiple values: one is returned directly, zero/many
 * reuse the independent reference representation. Items remain arbitrary data.
 * @param {any[]} items @returns {any} */
export function values(...items) { return items.length === 1 ? items[0] : new Values(items); }
/** Producer is a non-tail call; consumer rejoins the existing trampoline in
 * tail position. No values graph/then inspection, async joining or arity relaxation.
 * A procedure wrapper also makes first-class JS callback invocation resolve
 * internal tail requests rather than leaking them outside the trampoline. */
export const callWithValues = procedure(function(/** @type {Function} */producer, /** @type {Function} */consumer) {
  arity(arguments.length, 2);
  const produced = invoke(producer, []);
  return tail(consumer, produced instanceof Values ? produced.items : [produced]);
});
/** Synchronous dynamic extent only: acquisition failure does not enter cleanup;
 * entered bodies always unwind through after, whose refusal replaces a pending
 * result/refusal exactly as native finally does. Callback invocation retains
 * existing data/job policy. No Pending replay, await, continuations or restarts.
 * @param {Function} before @param {Function} during @param {Function} after @returns {any} */
export function dynamicWind(before, during, after) {
  arity(arguments.length, 3);
  invoke(before, []);
  try { return invoke(during, []); }
  finally { invoke(after, []); }
}
/** Explicit job primitives; unmarked foreign calls still refuse async results.
 * @param {any} value */
export function hostJobData(value) { return jobs.data(value); }
/** @param {Function} fn @param {any[]} args */
export function hostJobCall(fn, ...args) { return jobs.call(fn, args); }
/** @param {Function} fn */
export function hostJobAttempt(fn) { return jobs.attempt(invoke, fn); }
/** @param {any} job @param {Function} fn */
export function hostJobThen(job, fn) { return jobs.chain(invoke, job, fn); }
/** @param {any} job @param {Function} fn */
export function hostJobCatch(job, fn) { return jobs.recover(invoke, job, fn); }
/** @param {any} job @param {Function} fn */
export function hostJobFinally(job, fn) { return jobs.finalize(invoke, job, fn); }
/** @param {any} value */
export function hostJobIs(value) { return jobs.isJob(value); }
/** @param {Iterable<any>} items @param {Function} fn */
export function hostJobEach(items, fn) { return jobs.each(invoke, items, fn); }
/** Explicit native await at a platform boundary. @param {Function} fn @param {any[]} args */
export function hostJobAwaitCall(fn, ...args) { return jobs.awaitCall(fn, args); }
/** JS boundary only: resolving the receipt never implicitly joins its data.
 * @param {any} job */
export function hostJobResult(job) { return jobs.result(job); }
/** Native fetch is issued only by explicit caller execution, never at import.
 * @param {RequestInfo|URL} path */
export function hostFetch(path) { return fetch(path); }
/** Explicit native await semantics for existing mixed sync/async platform APIs.
 * Invocation is immediate; only this requested operation result is assimilated.
 * Ordinary calls/data receipts keep their existing policies.
 * @param {Function} fn @param {any[]} args @returns {Promise<any>} */
export async function hostAwaitCall(fn, ...args) { return Reflect.apply(fn, undefined, args); }
/** Fresh canonical pairs for a generated rest binding; no item graph conversion.
 * @param {any[]} items @returns {any} */
export function restList(items) { return referenceList(items); }
/** Canonical language lists, distinct from explicit native host arrays.
 * @param {any[]} items @returns {any} */
export function list(...items) { return referenceList(items); }
/** @param {any} first @param {any} rest */
export function cons(first, rest) { arity(arguments.length, 2); return new Pair(first, rest); }
/** @param {any} value @returns {Pair} */
function pair(value) {
  if (!(value instanceof Pair)) throw new TypeError('host-js: expected pair');
  return value;
}
/** @param {any} value @returns {any} */
export function car(value) { arity(arguments.length, 1); return pair(value).car; }
/** @param {any} value @returns {any} */
export function cdr(value) { arity(arguments.length, 1); return pair(value).cdr; }
/** @param {any} value @param {any} first */
export function setCar(value, first) { arity(arguments.length, 2); pair(value).car = first; return unspecified; }
/** @param {any} value @param {any} rest */
export function setCdr(value, rest) { arity(arguments.length, 2); pair(value).cdr = rest; return unspecified; }
/** @param {any} value */
export function isNull(value) { arity(arguments.length, 1); return value === NIL; }
/** @param {any} value */
export function isPair(value) { arity(arguments.length, 1); return value instanceof Pair; }
/** @param {any} value */
export function isList(value) { arity(arguments.length, 1); return listItems(value) !== null; }
/** cog-lisp apply accepts exactly a procedure and one proper list, not the
 * wider Scheme prefix-argument signature. Snapshot before consumer validation.
 * First-class callback invocation uses the same procedure/trampoline wrapper. */
export const apply = procedure(function(/** @type {Function} */fn, /** @type {any} */args) {
  arity(arguments.length, 2);
  const items = listItems(args);
  if (items === null) throw new TypeError('host-js: apply expected proper list');
  return tail(fn, items);
});
/** Shared job-result policy for generic and specialized foreign calls.
 * Trusted data-returning operations bypass this check in both paths.
 * @param {any} result @returns {any} */
export function foreignResult(result) {
  if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
    // Consume native Promise rejection, never invoke a foreign thenable.
    try { Promise.prototype.then.call(result, () => {}, () => {}); } catch { /* not a native Promise */ }
    throw new TypeError('host-js: async foreign results are not supported');
  }
  return result;
}
/** Proper tail calls for generated procedures, including calls through arguments.
 * @param {Function} fn @param {any[]} args @returns {any} */
export function invoke(fn, args) {
  for (;;) {
    if (typeof fn !== 'function') throw new TypeError('host-js: not a procedure');
    const body = bodies.get(fn);
    // These private registries are disjoint: procedure() registers generated
    // bodies; only native interop operations/wrappers enter dataResults.
    // Do not consult foreign policy for a generated body's returned data.
    const result = (body ?? fn)(...args);
    if (body === undefined && dataResults.has(fn)) return result;
    if (result instanceof TailCall) {
      fn = result.fn; args = result.args;
      continue;
    }
    // Generated code can return foreign data received as arguments or from
    // trusted reads. Jobs are checked where an unmarked foreign call issues
    // them, never by inspecting a generated procedure's returned data graph.
    if (body !== undefined) return result;
    return foreignResult(result);
  }
}
/** Explicit foreign Number predicates: these are not Lisp numeric-tower operations.
 * @param {unknown} value */
export function hostNumber(value) { return typeof value === 'number'; }
/** @param {unknown} value */
export function hostSafeInteger(value) { return Number.isSafeInteger(value); }
/** Native Number predicate, separate from Lisp exact integer values.
 * @param {unknown} value */
export function hostNumberInteger(value) { return Number.isInteger(value); }
/** @param {unknown} value */
export function hostPositive(value) { return typeof value === 'number' && value > 0; }

/** Literal strings reuse the reference value representation, not JS strings.
 * @param {string} text */
export function literalString(text) { return Object.freeze(new MString(text, true)); }
/** Explicit Lisp-string -> JS-string conversion; no coercion of foreign values.
 * @param {unknown} value */
export function hostText(value) {
  if (!(value instanceof MString)) throw new TypeError('host-js: expected Lisp string');
  return value.text;
}
/** @param {unknown} value */
export function hostObjectLike(value) { return value !== null && typeof value === 'object'; }
/** @param {unknown} value */
export function hostNonemptyString(value) { return typeof value === 'string' && value !== ''; }
/** @param {unknown} value */
export function hostString(value) { return typeof value === 'string'; }
/** Native JS operations are explicitly separate from Lisp truth/equality.
 * @param {unknown} value */
export function hostTruth(value) { return !!value; }
/** @param {unknown} value */
export function hostTypeof(value) { return typeof value; }
/** @param {unknown} left @param {unknown} right */
export function hostEqual(left, right) { return left === right; }
/** @param {unknown} value */
export function hostNull(value) { return value === null; }
/** @param {unknown} value */
export function hostUndefined(value) { return value === undefined; }
/** Explicit native data collection, not a user-VM capability or Lisp hash table. */
export function hostMap() { return new Map(); }
/** Native set identity/SameValueZero, distinct from Lisp aggregate semantics. */
export function hostSetCollection() { return new Set(); }
/** Explicit native iterable construction; keeps native add/iterator/refusal order.
 * @param {Iterable<any>} items */
export function hostNativeSet(items) { return new Set(items); }
/** Explicit host regular expression construction, never source evaluation.
 * @param {string} source @param {string} flags */
export function hostRegExp(source, flags) { return new RegExp(source, flags); }
/** Explicit native String conversion permits Symbols, unlike template conversion.
 * @param {any} value */
export function hostStringValue(value) { return String(value); }
/** Native null data, not Lisp false or the empty list. */
export function hostNullValue() { return null; }
/** Explicit native missing value, not Lisp unspecified. */
export function hostUndefinedValue() { return undefined; }
/** Native numeric division, not exact Lisp arithmetic.
 * @param {any} left @param {any} right */
export function hostDivide(left, right) { return left / right; }
/** Native numeric multiplication, distinct from Lisp numeric arithmetic.
 * @param {any} left @param {any} right */
export function hostMultiply(left, right) { return left * right; }
/** Explicit platform scope construction; never performed at import. */
export function hostAbortController() { return new AbortController(); }
/** @param {()=>void} callback @param {number} ms */
export function hostTimeout(callback, ms) { return setTimeout(callback, ms); }
/** @param {ReturnType<typeof setTimeout>} timer */
export function hostClearTimeout(timer) { clearTimeout(timer); }
/** @param {string|URL} path @param {string|URL} base */
export function hostURL(path, base) { return new URL(path, base); }
/** Native Number conversion for platform header data. @param {any} value */
export function hostNumberValue(value) { return Number(value); }
/** Current native Promise namespace. Explicit caller controls lookup/scheduling. */
export function hostNativePromise() { return Promise; }
/** Preserve arbitrary native thrown/abort-reason data. @param {any} value */
export function hostThrow(value) { throw value; }
/** Native String constructor/static namespace, not generated Lisp strings. */
export function hostNativeString() { return String; }
/** Native Array static namespace for explicit platform interop. */
export function hostNativeArray() { return Array; }
/** Native typed-array static namespace. */
export function hostNativeByteArray() { return Uint8Array; }
/** Trusted platform crypto namespace; queried only on explicit caller execution. */
export function hostCrypto() { return crypto; }
/** One head plus native iterable spread; no cloning of item data.
 * @param {any} head @param {Iterable<any>} items */
export function hostArrayPrepend(head, items) { return [head, ...items]; }
/** Explicit native base64 operations; no I/O, VM authority or custom codec.
 * @param {string} binary */
export function hostBtoa(binary) { return btoa(binary); }
/** @param {string} text */
export function hostAtob(text) { return atob(text); }
/** Native host collections/packet operations, not Lisp vectors or numeric tower.
 * @param {any[]} items @returns {any[]} */
export function hostArray(...items) { return items; }
/** Native iterable spread, not a Lisp vector copy. @param {Iterable<any>} items */
export function hostArrayCopy(items) { return [...items]; }
/** Native positional iterable destructuring; one/two values only, with native
 * iterator close/error precedence. Not general Lisp array/list conversion.
 * @param {Iterable<any>} items @param {number} width */
export function hostUnpack(items, width) {
  if (width === 1) { const [first] = items; return [first]; }
  if (width === 2) { const [first, second] = items; return [first, second]; }
  throw new RangeError('host-js: unpack width must be1 or2');
}
/** Current native callback, not a manufactured Boolean wrapper. */
export function hostNativeBoolean() { return Boolean; }
/** Native bitwise flag composition. @param {any} left @param {any} right */
export function hostBitOr(left, right) { return left | right; }
/** Single native iterable loop with synchronous, data-returning callbacks.
 * Iteration/cleanup/refusals follow native for-of; no async job joining.
 * @param {Iterable<any>} items @param {(item:any)=>any} fn */
export function hostEach(items, fn) { for (const item of items) fn(item); }
/** Reusable host UTF-8 encoder; replacement of lone surrogates is native policy. */
export function hostTextEncoder() { return new TextEncoder(); }
/** @param {string} encoding @param {TextDecoderOptions} options */
export function hostTextDecoder(encoding, options) { return new TextDecoder(encoding, options); }
/** Native Uint8Array constructor overloads, not a generalized Lisp aggregate.
 * @param {any} length */
export function hostByteBuffer(length) { return new Uint8Array(length); }
/** Native error-reporting behavior; Error.message remains data until formatting.
 * @param {any} error @returns {any} */
export function hostErrorMessage(error) { return error instanceof Error ? error.message : String(error); }
/** Native error classification, without coercing arbitrary refusal data. @param {any} error */
export function hostErrorIs(error) { return error instanceof Error; }
/** @param {any} value @param {any} fallback @returns {any} */
export function hostNullish(value, fallback) { return value ?? fallback; }
/** Explicit JS addition, distinct from the generated Lisp numeric core.
 * @param {any} left @param {any} right @returns {any} */
export function hostAdd(left, right) { return left + right; }
/** @param {any} left @param {any} right @returns {number} */
export function hostSubtract(left, right) { return left - right; }
/** Explicit native numeric comparisons, not Lisp numeric-tower predicates.
 * @param {number} left @param {number} right */
export function hostGreater(left, right) { return left > right; }
/** Native relational comparison, including original coercion/refusal order.
 * @param {any} left @param {any} right */
export function hostLess(left, right) { return left < right; }
/** Native relational coercion/refusal order; not numeric-tower comparison.
 * @param {any} left @param {any} right */
export function hostLessEqual(left, right) { return left <= right; }
/** @param {number} left @param {number} right */
export function hostGreaterEqual(left, right) { return left >= right; }
/** Ordinary JS bracket access, preserving ToPropertyKey and inherited entries.
 * @param {any} object @param {any} key @returns {any} */
export function hostIndex(object, key) { return object[key]; }
/** Native property membership, including inherited entries/Proxy has/refusals.
 * @param {any} object @param {any} key */
export function hostHas(object, key) { return key in object; }
/** Construct a native packet view with its original coercion/range checks.
 * @param {ArrayBufferLike} buffer @param {number} [offset] @param {number} [length] */
export function hostDataView(buffer, offset, length) { return new DataView(buffer, offset, length); }
/** Explicit synchronous bare invocation whose result is data, not a job.
 * Callable validation happens after arguments; no then inspection or joining.
 * @param {Function} fn @param {any[]} args @returns {any} */
export function hostApplyData(fn, ...args) { return Reflect.apply(fn, undefined, args); }
/** Explicit synchronous generated thunk/refusal boundary. Results stay data;
 * no Promise/job joining, then inspection or recovery of a handler's refusal.
 * @param {Function} fn @param {Function} failed */
export function hostTryData(fn, failed) {
  try { return invoke(fn, []); }
  catch (error) { return invoke(failed, [error]); }
}
/** Emitter-only fused data-method call: receiver/property have already been
 * captured, and arguments fully evaluated. No temporary wrapper/registration,
 * method `.call`/`.apply` lookup, result inspection or asynchronous joining.
 * @param {Function} fn @param {any} receiver @param {any[]} args @returns {any} */
export function applyDataReceiver(fn, receiver, args) { return Reflect.apply(fn, receiver, args); }
/** Return the native math namespace; caller controls when functions are captured. */
export function hostMath() { return Math; }
/** JS exponentiation, explicitly distinct from Lisp exact/inexact expt.
 * @param {number} left @param {number} right */
export function hostPower(left, right) { return left ** right; }
/** Adapt an explicitly fixed-width host callback. Missing JS arguments are
 * undefined and extras are ignored; underlying Lisp procedure arity stays exact.
 * The returned arrow is non-constructable, with the public length/name of an
 * anonymous host callback. No dynamic code or asynchronous joining.
 * @param {Function} fn @param {number} width @returns {(...args:any[])=>any} */
export function hostCallback(fn, width) {
  if (typeof fn !== 'function') throw new TypeError('host-js: callback must be a procedure');
  if (!Number.isSafeInteger(width) || width < 0 || width > 32)
    throw new RangeError('host-js: callback width must be0..32');
  const callback = (/** @type {any[]} */...args) =>
    invoke(fn, Array.from({ length: width }, (_, index) => args[index]));
  Object.defineProperties(callback, { length: { value: width }, name: { value: '' } });
  dataResults.add(callback);
  return callback;
}
/** Explicit callback reflection boundary; ordinary Lisp arity remains checked.
 * @param {Function} fn @param {number} width @param {string} name */
export function hostNamedCallback(fn, width, name) {
  if (typeof name !== 'string') throw new TypeError('host-js: expected callback name');
  if (!Number.isSafeInteger(width) || width < 0 || width > 32) throw new TypeError('host-js: callback arity');
  if (width === 2 && name === '') {
    // A returned arrow has no inferred name and already has length two.
    const pair = anonymousPair(fn);
    dataResults.add(pair);
    return pair;
  }
  // Padding is internal bookkeeping, not another observable native Array.from.
  const callback = (/** @type {any[]} */...args) => {
    const inputs = [];
    for (let index = 0; index < width; index++) inputs[index] = args[index];
    return invoke(fn, inputs);
  };
  Object.defineProperties(callback, { length: { value: width }, name: { value: name } });
  dataResults.add(callback);
  return callback;
}
/** Exact integer -> JS safe integer, never silent rounding.
 * @param {unknown} value */
export function hostInteger(value) {
  if (typeof value !== 'bigint' || value < -9007199254740991n || value > 9007199254740991n)
    throw new RangeError('host-js: expected exact JS-safe integer');
  return Number(value);
}
/** Ordinary JS property access: includes inherited getters, primitive boxing
 * and original exceptions. No enumeration, cloning or thenable inspection.
 * @param {any} object @param {string} key @returns {any} */
export function hostGet(object, key) {
  if (typeof key !== 'string') throw new TypeError('host-js: expected JS property name');
  return object[key];
}
/** Capture receiver/property now; defer callable validation until invocation,
 * after caller argument evaluation. A call stays in the current synchronous
 * stack; no scheduler, synthetic event or manufactured activation.
 * @param {any} object @param {string} key @returns {(...args:any[])=>any} */
export function hostBindMethod(object, key) {
  const method = hostGet(object, key);
  return (...args) => Reflect.apply(method, object, args);
}
/** Explicit trusted host-source choice: the method's result is foreign data,
 * not an async job to join. No traversal of result/then getters. Already-issued
 * effects are not cancelled, rolled back or authorized by this annotation.
 * @param {any} object @param {string} key @returns {(...args:any[])=>any} */
export function hostBindDataMethod(object, key) {
  const method = hostBindMethod(object, key);
  dataResults.add(method);
  return method;
}
/** Native optional method call; null/undefined skip, other non-callables refuse.
 * Results remain data, with no then inspection or job joining.
 * @param {any} object @param {string} key */
export function hostOptionalDataCall(object, key) {
  const method = hostGet(object, key);
  return method === null || method === undefined ? undefined : Reflect.apply(method, object, []);
}
/** Explicit trusted host construction, with native new.target/argument semantics.
 * Constructor results remain data; no then inspection, jobs or VM authority.
 * @param {Function} constructor @param {any[]} args */
export function hostConstructData(constructor, ...args) { return Reflect.construct(constructor, args); }
/** Capture lookup/receiver now; spread the supplied iterable before native
 * callable validation, retaining its iterator/refusal order. Result is data.
 * This is explicit host interop, not general Lisp spread/apply/async joining.
 * @param {any} object @param {string} key @returns {(items:Iterable<any>)=>any} */
export function hostBindSpreadDataMethod(object, key) {
  const method = hostGet(object, key);
  const spread = (/** @type {Iterable<any>} */items) => Reflect.apply(method, object, [...items]);
  dataResults.add(spread);
  return spread;
}
/** Construct an ordinary JS object from explicit string-key/value arguments.
 * Define own data properties, including __proto__, without invoking setters.
 * @param {any[]} fields @returns {Record<string,any>} */
export function hostObject(...fields) {
  // Two string keys: computed names retain own data semantics even for __proto__.
  if (fields.length === 4 && typeof fields[0] === 'string' && typeof fields[2] === 'string') {
    return { [fields[0]]: fields[1], [fields[2]]: fields[3] };
  }
  if (fields.length % 2 !== 0) throw new TypeError('host-js: object key/value arity');
  /** @type {Record<string,any>} */ const object = {};
  for (let i = 0; i < fields.length; i += 2) {
    const key = fields[i];
    if (typeof key !== 'string') throw new TypeError('host-js: expected JS property name');
    Object.defineProperty(object, key, { value: fields[i + 1], enumerable: true, configurable: true, writable: true });
  }
  return object;
}
/** Native own enumerable object spread, including getter order and __proto__.
 * @param {any} object @returns {Record<string,any>} */
export function hostObjectCopy(object) { return { ...object }; }
/** Native entries snapshot: all selected values are read before caller iteration.
 * @param {any} object @returns {Array<[string,any]>} */
export function hostEntries(object) { return Object.entries(object); }
/** Own enumerable key snapshot without reading property values.
 * @param {any} object */
export function hostObjectKeys(object) { return Object.keys(object); }
/** Strict native assignment, not Lisp record mutation or defineProperty.
 * @param {any} object @param {string} key @param {any} value @returns {any} */
export function hostSet(object, key, value) {
  if (typeof key !== 'string') throw new TypeError('host-js: expected JS property name');
  return object[key] = value;
}
/** Explicit native JSON encoding, never execution or async joining.
 * @param {any} value @returns {string|undefined} */
export function hostJson(value) { return JSON.stringify(value); }
/** @param {any} text @returns {any} */
export function hostJsonParse(text) { return JSON.parse(text); }
/** Native array predicate, not Lisp pair/vector classification. @param {any} value */
export function hostArrayIs(value) { return Array.isArray(value); }
/** @param {any} object @returns {any} */
export function hostFreeze(object) { return Object.freeze(object); }
/** JS template interpolation, deliberately not String(value): Symbol refuses.
 * @param {any} value */
export function hostTemplate(value) { return `${value}`; }
/** @param {string[]} texts */
export function hostConcat(...texts) {
  if (texts.some(text => typeof text !== 'string')) throw new TypeError('host-js: expected JS strings');
  return texts.join('');
}
/** Throw a JS Error, not a Lisp condition or resumable restart.
 * @param {string} message @returns {never} */
export function hostError(message) {
  if (typeof message !== 'string') throw new TypeError('host-js: expected JS error message');
  throw new Error(message);
}
/** Native Error data construction, not throwing or a Lisp condition.
 * @param {string} message */
export function hostErrorValue(message) { return new Error(message); }
/** @param {string} message @returns {never} */
export function hostTypeError(message) {
  if (typeof message !== 'string') throw new TypeError('host-js: expected JS error message');
  throw new TypeError(message);
}
/** @param {string} message @returns {never} */
export function hostRangeError(message) {
  if (typeof message !== 'string') throw new TypeError('host-js: expected JS error message');
  throw new RangeError(message);
}

/** @param {Function} fn */
function anonymousPair(fn) {
  return (/** @type {any} */left, /** @type {any} */right) => invoke(fn, [left, right]);
}
