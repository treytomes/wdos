/**
 * The app's own name and version, read from its config: `package.json` is the
 * one place they are written, and nothing repeats them.
 *
 * The page fetches the same file (`fetchAppConfig`), so what the boot header
 * prints is what the app's package says.
 */

/** Where the app's config lives, relative to the page that fetches it. */
export const CONFIG_PATH = 'package.json';

/** User settings are separate from the app's name and version. */
export const DEFAULT_USER_CONFIG = Object.freeze({ 'tab-width': 8 });

/** @param {unknown} value a proposed tab-stop interval @returns {boolean} whether it is a positive safe integer */
export function isTabWidth(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * The app's name and its version.
 *
 * @typedef {object} AppConfig
 * @property {string} name the app's name, as `package.json` gives it
 * @property {string} version the version it ships as
 */

/**
 * The app's name and version, taken from a parsed `package.json`.
 *
 * @param {unknown} pkg the parsed file
 * @returns {AppConfig} the two fields the boot header needs
 * @throws {Error} when the file has no name, or no version
 */
export function readAppConfig(pkg) {
  const fields = pkg !== null && typeof pkg === 'object' ? /** @type {Record<string, unknown>} */ (pkg) : {};
  const { name, version } = fields;
  if (typeof name !== 'string' || name === '') throw new Error('package.json has no name');
  if (typeof version !== 'string' || version === '') throw new Error('package.json has no version');
  return Object.freeze({ name, version });
}

/**
 * The boot header's line: the app's name and version, which both come from its
 * config.
 *
 * @param {AppConfig} config the app's config
 * @returns {string} the line, without its newline
 */
export function bannerLine(config) {
  return `${config.name} ${config.version}`;
}

/**
 * Fetch the app's config, which the page is served beside.
 *
 * @param {string} [path] the config file, relative to the page
 * @returns {Promise<AppConfig>} its name and version
 * @throws {Error} when the file does not load, or says neither
 */
export async function fetchAppConfig(path = CONFIG_PATH) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} did not load: ${response.status} ${response.statusText}`);
  return readAppConfig(JSON.parse(await response.text()));
}
