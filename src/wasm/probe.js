/**
 * What the engine can run, asked of the engine itself.
 *
 * The compiled runtime (TODO.md, Track E; docs/runtime.md) is built on a few
 * WebAssembly features that are newer than the MVP: GC structs and arrays,
 * `i31ref`, tail calls through function references, exceptions with `exnref`,
 * GC types that are the same type in two modules, and a table of GC references
 * that two modules share. A browser or webview that lacks one fails to
 * instantiate the runtime with a message about bytes, not about features. So
 * each feature here is a module of a few dozen bytes, built by hand, that is
 * validated, instantiated and run; a feature is there only when its module
 * answers what it should. An engine that parses an instruction and then runs it
 * wrongly is caught as well as one that refuses it.
 *
 * Nothing here touches the DOM, so the paces run it in Node
 * (`tools/paces-wasm.mjs`) and `public/probe.html` runs it in a page or a
 * Tauri webview.
 */

/* ------------------------------------------------------------- encoding */

/**
 * @param {number} n a non-negative integer
 * @returns {number[]} its unsigned LEB128 bytes
 */
function u32(n) {
  const out = [];
  let rest = n >>> 0;
  do {
    let byte = rest & 0x7f;
    rest >>>= 7;
    if (rest !== 0) byte |= 0x80;
    out.push(byte);
  } while (rest !== 0);
  return out;
}

/**
 * @param {number} n a 32-bit integer
 * @returns {number[]} its signed LEB128 bytes, as `i32.const` takes them
 */
function s32(n) {
  const out = [];
  let rest = n | 0;
  for (;;) {
    const byte = rest & 0x7f;
    rest >>= 7;
    if ((rest === 0 && (byte & 0x40) === 0) || (rest === -1 && (byte & 0x40) !== 0)) {
      out.push(byte);
      return out;
    }
    out.push(byte | 0x80);
  }
}

/**
 * @param {number[][]} items encoded items
 * @returns {number[]} them as a vector: a count, then each
 */
function vec(items) {
  return [...u32(items.length), ...items.flat()];
}

/**
 * @param {string} text an ASCII name
 * @returns {number[]} it as a WebAssembly name
 */
function name(text) {
  return vec([...text].map((c) => [c.charCodeAt(0)]));
}

/**
 * @param {number} id the section's id
 * @param {number[][]} entries its entries
 * @returns {number[]} the section
 */
function section(id, entries) {
  const body = vec(entries);
  return [id, ...u32(body.length), ...body];
}

/**
 * @param {number[]} code the body's instructions, without the final `end`
 * @returns {number[]} a code-section entry with no locals
 */
function body(code) {
  const bytes = [0x00, ...code, 0x0b];
  return [...u32(bytes.length), ...bytes];
}

/**
 * @param {number[][]} sections the sections, in the order the binary format wants
 * @returns {Uint8Array<ArrayBuffer>} the module
 */
function module(sections) {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}

/** Section ids, in the order a module lists them. */
const TYPE = 1;
const IMPORT = 2;
const FUNCTION = 3;
const TABLE = 4;
const TAG = 13;
const EXPORT = 7;
const CODE = 10;

/** Value types, abstract heap types and the GC prefix. */
const I32 = 0x7f;
const EQREF = 0x6d;
const I31 = 0x6c;
const EXNREF = 0x69;
const REF = 0x64;
const GC = 0xfb;

/** The GC instructions used here, after the 0xFB prefix. */
const STRUCT_NEW = 0x00;
const STRUCT_GET = 0x02;
const REF_CAST = 0x16;
const REF_I31 = 0x1c;
const I31_GET_S = 0x1d;

/** A value type: one byte, or the bytes of a reference to a defined type. */
/** @typedef {number | number[]} ValType */

/**
 * @param {ValType[]} params parameter types
 * @param {ValType[]} results result types
 * @returns {number[]} a function type
 */
function funcType(params, results) {
  const types = (/** @type {ValType[]} */ list) => vec(list.map((t) => (typeof t === 'number' ? [t] : t)));
  return [0x60, ...types(params), ...types(results)];
}

/**
 * @param {number[]} fields field value types, each mutable
 * @returns {number[]} a struct type
 */
function structType(fields) {
  return [0x5f, ...vec(fields.map((t) => [t, 0x01]))];
}

/**
 * @param {string} as the export's name
 * @param {number} kind 0 function, 1 table
 * @param {number} index what is exported
 * @returns {number[]} an export entry
 */
function exported(as, kind, index) {
  return [...name(as), kind, ...u32(index)];
}

/* --------------------------------------------------------------- probes */

/**
 * A feature, the module that shows it, and what the module must answer.
 *
 * @typedef {object} Feature
 * @property {string} name the short name a report and a missing list use
 * @property {string} what what the compiled runtime uses it for
 * @property {boolean} needed whether the compiled runtime cannot run without it
 * @property {() => true | string} run instantiate and check; true, or what went wrong
 */

/**
 * Compile and instantiate, synchronously: every module here is a few dozen
 * bytes, well under what a page's main thread may compile at once.
 *
 * @param {Uint8Array<ArrayBuffer>} bytes the module
 * @param {WebAssembly.Imports} [imports] what it imports
 * @returns {WebAssembly.Instance} the instance
 * @throws {Error} with "does not validate" when the engine refuses the bytes
 */
function instantiate(bytes, imports = {}) {
  if (!WebAssembly.validate(bytes)) throw new Error('does not validate');
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), imports);
}

/**
 * @param {WebAssembly.Instance} instance an instance
 * @param {string} as an export's name
 * @returns {Function} the exported function
 */
function fn(instance, as) {
  return /** @type {Function} */ (instance.exports[as]);
}

/** A struct of one mutable i32: made, read, and added to. */
const GC_MODULE = module([
  section(TYPE, [structType([I32]), funcType([], [I32])]),
  section(FUNCTION, [u32(1)]),
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [body([0x41, ...s32(41), GC, STRUCT_NEW, 0x00, GC, STRUCT_GET, 0x00, 0x00, 0x41, 0x01, 0x6a])]),
]);

/** An i32 made an `i31ref` and read back, signed. */
const I31_MODULE = module([
  section(TYPE, [funcType([I32], [I32])]),
  section(FUNCTION, [u32(0)]),
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [body([0x20, 0x00, GC, REF_I31, GC, I31_GET_S])]),
]);

/**
 * A count down that calls itself through `return_call_ref`: a million calls
 * deep, it overflows any stack unless each call replaces its caller's frame.
 */
const TAIL_MODULE = module([
  section(TYPE, [funcType([I32], [I32])]),
  section(FUNCTION, [u32(0)]),
  // The export also declares function 0, which `ref.func` requires.
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [
    body([
      0x20, 0x00, 0x45, // local.get 0, i32.eqz
      0x04, I32, 0x41, ...s32(42), // if (result i32) i32.const 42
      0x05, 0x20, 0x00, 0x41, 0x01, 0x6b, // else local.get 0, i32.const 1, i32.sub
      0xd2, 0x00, 0x15, 0x00, // ref.func 0, return_call_ref 0
      0x0b, // end
    ]),
  ]),
]);

/**
 * A throw caught by `catch_all_ref`, rethrown with `throw_ref`, and caught by
 * its tag with its payload: the shape `dynamic-wind` and `guard` compile to.
 */
const EXN_MODULE = module([
  section(TYPE, [funcType([I32], []), funcType([], [I32])]),
  section(FUNCTION, [u32(1)]),
  section(TAG, [[0x00, ...u32(0)]]),
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [
    body([
      0x02, I32, // block (result i32)
      0x1f, 0x40, ...vec([[0x00, 0x00, 0x00]]), // try_table (catch tag 0 -> the block)
      0x02, EXNREF, // block (result exnref)
      0x1f, 0x40, ...vec([[0x03, 0x00]]), // try_table (catch_all_ref -> that block)
      0x41, ...s32(7), 0x08, 0x00, // i32.const 7, throw 0
      0x0b, 0x00, // end, unreachable
      0x0b, 0x0a, // end, throw_ref
      0x0b, 0x00, // end, unreachable
      0x0b, // end
    ]),
  ]),
]);

/** The pair type and `cons`'s type, written alike in two modules. */
const PAIR_TYPES = [structType([EQREF, EQREF]), funcType([EQREF, EQREF], [[REF, 0x00]])];

/** The runtime's half: `cons`, exported. */
const PAIR_RUNTIME = module([
  section(TYPE, PAIR_TYPES),
  section(FUNCTION, [u32(1)]),
  section(EXPORT, [exported('cons', 0, 0)]),
  section(CODE, [body([0x20, 0x00, 0x20, 0x01, GC, STRUCT_NEW, 0x00])]),
]);

/**
 * A line's half: its own copy of the types, `cons` imported at them, and a pair
 * made there taken apart here.
 *
 * @param {number[][]} types the line's type section
 * @returns {Uint8Array<ArrayBuffer>} the module
 */
function pairLine(types) {
  return module([
    section(TYPE, [...types, funcType([], [I32])]),
    section(IMPORT, [[...name('runtime'), ...name('cons'), 0x00, ...u32(1)]]),
    section(FUNCTION, [u32(2)]),
    section(EXPORT, [exported('run', 0, 1)]),
    section(CODE, [
      body([
        0x41, 0x01, GC, REF_I31, 0x41, 0x02, GC, REF_I31, // 1 and 2 as i31ref
        0x10, 0x00, // call cons
        GC, STRUCT_GET, 0x00, 0x00, // its car
        GC, REF_CAST, I31, GC, I31_GET_S, // as an i31, signed
      ]),
    ]),
  ]);
}

/** A table of `eqref`, exported: the global table's shape. */
const TABLE_RUNTIME = module([
  section(TABLE, [[EQREF, 0x00, ...u32(1)]]),
  section(EXPORT, [exported('globals', 1, 0)]),
]);

/** A line that sets, grows and reads the runtime's table. */
const TABLE_LINE = module([
  section(TYPE, [funcType([], [I32])]),
  section(IMPORT, [[...name('runtime'), ...name('globals'), 0x01, EQREF, 0x00, ...u32(1)]]),
  section(FUNCTION, [u32(0)]),
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [
    body([
      0x41, 0x00, 0x41, 0x05, GC, REF_I31, 0x26, 0x00, // table.set 0 to 5
      0xd0, EQREF, 0x41, 0x04, 0xfc, 0x0f, 0x00, 0x1a, // grow by 4 nulls, drop the old size
      0x41, 0x00, 0x25, 0x00, GC, REF_CAST, I31, GC, I31_GET_S, // table.get 0, as an i31
      0xfc, 0x10, 0x00, 0x6a, // plus table.size
    ]),
  ]),
]);

/** Every feature, needed ones first. @type {Feature[]} */
export const FEATURES = [
  {
    name: 'gc',
    what: 'structs and arrays for pairs, strings, vectors and every other heap value',
    needed: true,
    run() {
      const answer = fn(instantiate(GC_MODULE), 'run')();
      return answer === 42 || `a struct read back ${answer}, not 42`;
    },
  },
  {
    name: 'i31ref',
    what: 'fixnums that need no allocation',
    needed: true,
    run() {
      const run = fn(instantiate(I31_MODULE), 'run');
      const cases = [
        [-5, -5],
        [2 ** 30 - 1, 2 ** 30 - 1],
        [2 ** 30, -(2 ** 30)],
      ];
      for (const [given, wanted] of cases) {
        const answer = run(given);
        if (answer !== wanted) return `${given} came back as ${answer}, not ${wanted}`;
      }
      return true;
    },
  },
  {
    name: 'tail-calls',
    what: 'a call in tail position that replaces its caller, as cog-lisp\'s tail calls do',
    needed: true,
    run() {
      const answer = fn(instantiate(TAIL_MODULE), 'run')(1_000_000);
      return answer === 42 || `a million tail calls answered ${answer}, not 42`;
    },
  },
  {
    name: 'exnref',
    what: 'try_table, catch_all_ref and throw_ref, for guard, restarts and dynamic-wind',
    needed: true,
    run() {
      const answer = fn(instantiate(EXN_MODULE), 'run')();
      return answer === 7 || `the rethrown payload was ${answer}, not 7`;
    },
  },
  {
    name: 'shared-types',
    what: 'a line\'s module and the runtime\'s agreeing on a GC type each declares',
    needed: true,
    run() {
      const runtime = instantiate(PAIR_RUNTIME);
      const answer = fn(instantiate(pairLine(PAIR_TYPES), { runtime: runtime.exports }), 'run')();
      if (answer !== 1) return `the pair's car was ${answer}, not 1`;
      // A line whose pair has one field is a different type, and must not link.
      try {
        instantiate(pairLine([structType([EQREF]), PAIR_TYPES[1] ?? []]), { runtime: runtime.exports });
      } catch (error) {
        if (error instanceof WebAssembly.LinkError) return true;
        throw error;
      }
      return 'a different pair type linked';
    },
  },
  {
    name: 'shared-table',
    what: 'one table of eqref that the runtime exports and every line grows and reads',
    needed: true,
    run() {
      const runtime = instantiate(TABLE_RUNTIME);
      const answer = fn(instantiate(TABLE_LINE, { runtime: runtime.exports }), 'run')();
      if (answer !== 10) return `the line read ${answer}, not 10`;
      const table = /** @type {WebAssembly.Table} */ (runtime.exports.globals);
      return table.length === 5 || `the runtime saw ${table.length} slots, not 5`;
    },
  },
  {
    name: 'jspi',
    what: 'suspending the Wasm stack on a promise (a way for the break loop to wait for a line)',
    needed: false,
    run() {
      const api = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (WebAssembly));
      return (typeof api.Suspending === 'function' && typeof api.promising === 'function') || 'no WebAssembly.Suspending';
    },
  },
];

/**
 * What one feature's probe found.
 *
 * @typedef {object} Finding
 * @property {string} name the feature
 * @property {boolean} needed whether the compiled runtime needs it
 * @property {boolean} ok whether the engine ran it and answered rightly
 * @property {string} detail what went wrong, or `''`
 */

/**
 * Probe each feature. A probe that throws is a finding, never an exception.
 *
 * @param {Feature[]} [features] what to probe
 * @returns {Finding[]} one finding per feature, in order
 */
export function probe(features = FEATURES) {
  return features.map((feature) => {
    let result;
    try {
      result = feature.run();
    } catch (error) {
      result = error instanceof Error ? error.message : String(error);
    }
    return { name: feature.name, needed: feature.needed, ok: result === true, detail: result === true ? '' : result };
  });
}

/**
 * The needed features an engine lacks, as one line a person can act on, or
 * `null` when nothing needed is missing.
 *
 * @param {Finding[]} findings what {@link probe} found
 * @returns {string | null} e.g. `this engine cannot run the compiled runtime: it lacks exnref (does not validate)`
 */
export function missingLine(findings) {
  const missing = findings.filter((f) => f.needed && !f.ok);
  if (missing.length === 0) return null;
  const names = missing.map((f) => `${f.name} (${f.detail})`).join(', ');
  return `this engine cannot run the compiled runtime: it lacks ${names}`;
}

/** Non-tail recursion, `n` deep: `depth(n) = 1 + depth(n - 1)`. */
const DEPTH_MODULE = module([
  section(TYPE, [funcType([I32], [I32])]),
  section(FUNCTION, [u32(0)]),
  section(EXPORT, [exported('run', 0, 0)]),
  section(CODE, [
    body([
      0x20, 0x00, 0x45, 0x04, I32, 0x41, 0x00, // if n = 0 then 0
      0x05, 0x20, 0x00, 0x41, 0x01, 0x6b, 0x10, 0x00, 0x41, 0x01, 0x6a, // else depth(n - 1) + 1
      0x0b,
    ]),
  ]),
]);

/**
 * How deep a small Wasm function can recurse, not in tail position, before the
 * engine reports a stack overflow: the floor a compiled program's own
 * recursion stands on. A real procedure's frames are larger, so its depth is
 * lower; this measures the engine, not the compiler.
 *
 * @param {number} [ceiling] the most to try
 * @returns {number} the deepest call that returned
 */
export function stackDepth(ceiling = 1 << 24) {
  const run = fn(instantiate(DEPTH_MODULE), 'run');
  let low = 0;
  let high = ceiling;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    let ok;
    try {
      ok = run(mid) === mid;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      ok = false;
    }
    if (ok) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * The probes' modules, by name, for the paces that check the Lisp encoder
 * (`lib/compiler/wasm.lisp`) writes the same bytes.
 */
export const MODULES = {
  gc: GC_MODULE,
  i31: I31_MODULE,
  tail: TAIL_MODULE,
  exn: EXN_MODULE,
  pairRuntime: PAIR_RUNTIME,
  pairLine: pairLine(PAIR_TYPES),
  tableRuntime: TABLE_RUNTIME,
  tableLine: TABLE_LINE,
  depth: DEPTH_MODULE,
};
