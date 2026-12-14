/**
 * Command-line options shared by the pace runner and individual modules.
 * Kept free of process hooks so parsing can be tested without running checks.
 */

/**
 * @param {string[]} args command-line arguments
 * @returns {{ modules: string[], check: string | null, timing: boolean, list: boolean, help: boolean, browser: boolean, port: string | null }} options
 */
export function parsePaceOptions(args) {
  const options = { modules: /** @type {string[]} */ ([]), check: /** @type {string | null} */ (null), timing: false,
    list: false, help: false, browser: false, port: /** @type {string | null} */ (null) };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--module' || arg === '--check' || arg === '--port') {
      const value = args[++i];
      if (value === undefined || value.trim() === '' || value.startsWith('--')) {
        throw new Error(`${arg} needs a non-empty value`);
      }
      if (arg === '--module') options.modules.push(value);
      else if (arg === '--check') options.check = value;
      else options.port = value;
    } else if (arg === '--timing') options.timing = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--browser') options.browser = true;
    else throw new Error(`unknown pace option: ${arg}`);
  }
  if (options.browser && (options.modules.length > 0 || options.check !== null || options.timing || options.list)) {
    throw new Error('--browser cannot be combined with headless filters, --list or --timing');
  }
  if (options.port !== null && !options.browser) throw new Error('--port needs --browser');
  return options;
}

/**
 * Literal, case-insensitive matching: punctuation in a check name is not a regex.
 * @param {string} name full check label, including its group
 * @param {string | null} filter substring, or null for all checks
 * @returns {boolean} whether the check matches
 */
export function matchesPace(name, filter) {
  return filter === null || name.toLowerCase().includes(filter.toLowerCase());
}

/** @param {number} ms elapsed milliseconds @returns {string} a readable duration */
export function paceDuration(ms) {
  return ms < 1000 ? `${ms.toFixed(1)} ms` : `${(ms / 1000).toFixed(2)} s`;
}
