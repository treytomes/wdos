/**
 * Persistent, declarative user settings from the machine's /home disk.
 * JSON is data, not startup code. A missing file means defaults; a damaged or
 * inaccessible file must never keep a user out of the REPL or be overwritten.
 */
import { DEFAULT_USER_CONFIG, isTabWidth } from '../config.js';
import { ERRNO, OPEN, STATUS } from '../fs/status.js';

export const USER_CONFIG_PATH = '/home/.wdos.json';
export const USER_CONFIG_MAX_BYTES = 16384;

/** @typedef {{ 'tab-width': number }} UserConfig */
/** @typedef {{ config: Readonly<UserConfig>, warnings: string[] }} UserConfigResult */

/**
 * @param {unknown} data parsed JSON
 * @returns {UserConfigResult} validated settings and warnings for ignored values
 */
export function parseUserConfig(data) {
  /** @type {UserConfig} */
  const config = { ...DEFAULT_USER_CONFIG };
  /** @type {string[]} */
  const warnings = [];
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { config, warnings: ['settings must be a JSON object; using defaults'] };
  }
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'tab-width') warnings.push(`unknown setting ${JSON.stringify(key)}; ignored`);
    else if (!isTabWidth(value)) warnings.push(`tab-width must be a positive safe integer; using ${DEFAULT_USER_CONFIG['tab-width']}`);
    else config['tab-width'] = /** @type {number} */ (value);
  }
  return { config: Object.freeze(config), warnings };
}

/**
 * Read through the VFS, after /home has been restored to its selected disk.
 * All handles close even after a read/parse failure. No settings file is ever
 * created or rewritten implicitly, especially in a user's mounted host folder.
 * @param {import('../fs/vfs.js').Vfs} vfs the machine's tree
 * @returns {Promise<UserConfigResult>} settings and path-qualified diagnostics
 */
export async function loadUserConfig(vfs) {
  let fd = -1;
  /** @type {UserConfigResult} */
  let result = { config: DEFAULT_USER_CONFIG, warnings: [] };
  try {
    fd = await vfs.open(USER_CONFIG_PATH, OPEN.read);
    if (fd === STATUS.notFound) return result;
    if (fd < 0) throw new Error(`cannot open settings: ${ERRNO[fd] ?? fd}`);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let source = '';
    let total = 0;
    const buffer = new Uint8Array(4096);
    for (;;) {
      const count = await vfs.read(fd, buffer);
      if (count < 0) throw new Error(`cannot read settings: ${ERRNO[count] ?? count}`);
      if (count === 0) break;
      total += count;
      if (total > USER_CONFIG_MAX_BYTES) throw new Error(`settings exceed ${USER_CONFIG_MAX_BYTES} bytes`);
      source += decoder.decode(buffer.subarray(0, count), { stream: true });
    }
    source += decoder.decode();
    result = parseUserConfig(JSON.parse(source));
  } catch (error) {
    result.warnings.push(`${error instanceof Error ? error.message : String(error)}; using defaults`);
  } finally {
    if (fd >= 0) {
      try {
        const status = await vfs.close(fd);
        if (status < 0) result.warnings.push(`cannot close settings: ${ERRNO[status] ?? status}`);
      } catch (error) {
        result.warnings.push(`cannot close settings: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { config: result.config, warnings: result.warnings.map((warning) => `${USER_CONFIG_PATH}: ${warning}`) };
}

/**
 * A private startup file seeds the VM's public hash table before /etc/init.lisp.
 * It uses only validated numeric data, never interpolated executable user text.
 * @param {Readonly<UserConfig>} config validated settings
 * @returns {string} Lisp source that initializes *env*
 */
export function environmentSource(config) {
  return `(hash-table-set! *env* 'tab-width ${config['tab-width']})\n`;
}
