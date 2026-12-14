/**
 * Selection and wall-clock timing for every headless check harness.
 * Browser imports are inert: only the Node process installs the final report.
 */
import { matchesPace, paceDuration, parsePaceOptions } from './paces-options.mjs';

const node = typeof process !== 'undefined' && typeof process.on === 'function';
const options = parsePaceOptions(node ? process.argv.slice(2) : []);
let selected = 0;
let filtered = 0;
/** @type {Array<{ name: string, ms: number }>} */
const timings = [];

/** @param {string} name full label @returns {boolean} whether it matches, without recording an attempt */
export function matchesCheck(name) {
  return matchesPace(name, options.check);
}

/**
 * Select a check before its body (and expensive setup) runs.
 * @param {string} name full label
 * @returns {(() => void) | null} record its duration when done, or null to omit it
 */
export function beginCheck(name) {
  if (!matchesCheck(name)) {
    filtered += 1;
    return null;
  }
  selected += 1;
  const start = performance.now();
  return () => {
    timings.push({ name, ms: performance.now() - start });
  };
}

if (node) {
  process.once('beforeExit', () => {
    if (options.check !== null) {
      console.log(`\npaces filter: ${selected} selected, ${filtered} omitted`);
      if (selected === 0 && !process.exitCode) {
        // The runner continues past a matchless module, but rejects an entire
        // run with no matches. Direct module invocation also fails, never green.
        console.error(`paces: no checks matched ${JSON.stringify(options.check)} in this module`);
        process.exitCode = 2;
      }
    }
    if (options.timing && timings.length > 0) {
      console.log('\nslowest checks (wall time, including setup inside the check):');
      for (const result of [...timings].sort((a, b) => b.ms - a.ms).slice(0, 10)) {
        console.log(`  ${paceDuration(result.ms).padStart(10)}  ${result.name}`);
      }
    }
  });
}
