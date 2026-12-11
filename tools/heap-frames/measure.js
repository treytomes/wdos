/**
 * Check and time the heap-frames prototype (tools/heap-frames/prototype.lisp)
 * in whatever thread runs this: tools/heap-frames/worker.js runs it in a Node
 * worker and in a page's module worker, where wdos's REPL runs.
 *
 * Nothing here touches the DOM or Node, so both run the same code.
 */

/**
 * What the prototype found.
 *
 * @typedef {object} Findings
 * @property {string[]} failures each check that answered wrongly; none when the protocol works
 * @property {number} checks how many checks ran
 * @property {number} plainDepth how deep `plain` (today's code) recursed before the stack overflowed
 * @property {number} resumableDepth how deep `down` recursed with no mark, the same way
 * @property {number} deep how deep `down` went with the mark at 1,000 (the most tried)
 * @property {number} plainNs nanoseconds per call of `plain`, 1,000 deep, best of five
 * @property {number} resumableNs nanoseconds per call of `down`, never spilling, the same way
 * @property {{ mark: number, ns: number }[]} spills nanoseconds per call of `down`, a million deep, by mark
 */

/**
 * The answer `down` must give: f(limit) = 0, f(n) = n - f(n + 1).
 *
 * @param {number} limit where the recursion stops
 * @returns {number} f(0)
 */
function expected(limit) {
  let f = 0;
  for (let n = limit - 1; n >= 0; n -= 1) f = n - f;
  return f;
}

/**
 * The deepest limit `run` reaches before the stack overflows.
 *
 * @param {(n: number) => number} run a recursion from 0 up to the limit
 * @param {WebAssembly.Global} limit its limit
 * @param {number} ceiling the most to try
 * @returns {number} the deepest that returned
 */
function deepest(run, limit, ceiling) {
  let low = 0;
  let high = ceiling;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    limit.value = mid;
    let ok;
    try {
      ok = run(0) === expected(mid);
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
 * Nanoseconds per call, best of five.
 *
 * @param {() => void} work the work
 * @param {number} calls how many calls it makes
 * @returns {number} the time per call
 */
function timed(work, calls) {
  work();
  let best = Infinity;
  for (let round = 0; round < 5; round += 1) {
    const start = performance.now();
    work();
    best = Math.min(best, performance.now() - start);
  }
  return Math.round((best * 1e6) / calls * 10) / 10;
}

/**
 * Check the protocol, then measure it.
 *
 * @param {Uint8Array<ArrayBuffer>} bytes the prototype module
 * @returns {Findings} what it found
 */
export function measure(bytes) {
  const exports = /** @type {Record<string, any>} */ (new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports);
  const { down, catcher, protector, plain, mark, limit, afters, depth } = exports;
  const error = /** @type {WebAssembly.Tag} */ (exports.error);
  /** @type {string[]} */
  const failures = [];
  let checks = 0;
  /** @param {boolean} ok @param {string} what */
  const check = (ok, what) => {
    checks += 1;
    if (!ok) failures.push(what);
  };

  const never = 1_000_000_000;
  for (const m of [never, 1000, 100, 7, 2, 1]) {
    mark.value = m;
    for (const l of m === never ? [0, 1, 2, 10, 500] : [0, 1, 2, 10, 500, 100_000]) {
      limit.value = l;
      const got = down(0);
      check(got === expected(l), `down to ${l}, mark ${m}: ${got}, not ${expected(l)}`);
      check(depth.value === 0, `down to ${l}, mark ${m}: the depth is left at ${depth.value}`);
      const caught = catcher(0);
      check(caught === 1042, `catcher to ${l}, mark ${m}: ${caught}, not 1042`);
      check(depth.value === 0, `catcher to ${l}, mark ${m}: the depth is left at ${depth.value}`);
      afters.value = 0;
      let thrown = null;
      try {
        protector(0);
      } catch (e) {
        thrown = e;
      }
      const payload = thrown instanceof WebAssembly.Exception && thrown.is(error) ? thrown.getArg(error, 0) : thrown;
      check(payload === 42, `protector to ${l}, mark ${m}: raised ${payload}, not the error 42`);
      check(afters.value === 1, `protector to ${l}, mark ${m}: its after ran ${afters.value} times, not once`);
    }
  }

  mark.value = never;
  const plainDepth = deepest(plain, limit, 1 << 22);
  const resumableDepth = deepest(down, limit, 1 << 22);

  mark.value = 1000;
  limit.value = 1_000_000;
  let deep = 0;
  for (const l of [1_000_000, 10_000_000]) {
    limit.value = l;
    if (down(0) !== expected(l)) break;
    deep = l;
  }

  limit.value = 1000;
  mark.value = never;
  const plainNs = timed(() => {
    for (let i = 0; i < 1000; i += 1) plain(0);
  }, 1_000_000);
  const resumableNs = timed(() => {
    for (let i = 0; i < 1000; i += 1) down(0);
  }, 1_000_000);

  limit.value = 1_000_000;
  const spills = [100, 500, 1000].map((m) => {
    mark.value = m;
    return { mark: m, ns: timed(() => down(0), 1_000_000) };
  });

  return { failures, checks, plainDepth, resumableDepth, deep, plainNs, resumableNs, spills };
}
