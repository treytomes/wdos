/** Standalone application data. Paths/arguments are data, never startup code. */
export const APP_LIMITS = Object.freeze({ files: 512, file: 4 * 1024 * 1024, total: 16 * 1024 * 1024 });

/** @param {unknown} value @returns {string} canonical relative virtual/source path */
export function appPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 ||
      /[\u0000-\u001f\u007f\\:]/u.test(value)) throw new Error('Invalid application path');
  if (new TextEncoder().encode(value).length > 240) throw new Error('Application paths exceed 240 UTF-8 bytes');
  for (const part of value.split('/')) {
    if (!part || part.startsWith('.') || new TextEncoder().encode(part).length > 255)
      throw new Error(`Invalid application path: ${value}`);
    for (const c of part) {
      const n = /** @type {number} */ (c.codePointAt(0));
      if (n >= 0xd800 && n <= 0xdfff) throw new Error('Invalid Unicode application path');
    }
  }
  return value;
}

/** @param {unknown} value @returns {string[]} */
export function appArguments(value) {
  if (!Array.isArray(value) || value.length > 128 || value.some(v => typeof v !== 'string'))
    throw new Error('Application arguments must be at most 128 strings');
  for (const text of value) for (const c of text) {
    const n = /** @type {number} */ (c.codePointAt(0));
    if (n >= 0xd800 && n <= 0xdfff) throw new Error('Invalid Unicode application argument');
  }
  return /** @type {string[]} */ (value);
}

/** @param {string} entry @param {string[]} args @returns {Uint8Array<ArrayBuffer>} */
export function appScript(entry, args) {
  const quote = (/** @type {string} */ text) => '"' + Array.from(text, c => {
    const n = /** @type {number} */ (c.codePointAt(0));
    return c === '"' || c === '\\' ? '\\' + c : n < 32 ? '\\x' + n.toString(16) + ';' : c;
  }).join('') + '"';
  const bytes = new TextEncoder().encode('(' + ['/app/' + appPath(entry), ...appArguments(args)].map(quote).join(' ') + ')');
  if (bytes.length > 65536) throw new Error('Application entry arguments exceed 64 KiB');
  return bytes;
}

/** @typedef {{format:1,name:string,version:string,entry:string,args:string[],files:{path:string,size:number,sha256:string,base64:string}[]}} AppBundle */
/** @typedef {{name:string,version:string,entry:string,args:string[],files:ReadonlyArray<readonly [string,Uint8Array<ArrayBuffer>]>,script:Uint8Array<ArrayBuffer>}} DecodedApp */

/** Validate/decode everything before creating the VM or touching its filesystem.
 * @param {unknown} input @returns {Promise<DecodedApp>} */
export async function decodeAppBundle(input) {
  if (!input || typeof input !== 'object') throw new Error('Invalid application bundle');
  const b = /** @type {AppBundle} */ (input);
  if (Object.keys(b).some(key => !['format','name','version','entry','args','files'].includes(key)))
    throw new Error('Unknown application bundle field');
  if (b.format !== 1 || typeof b.name !== 'string' || !b.name.trim() || b.name.length > 80 ||
      typeof b.version !== 'string' || !b.version || b.version.length > 40 ||
      /[\u0000-\u001f\u007f]/u.test(b.name + b.version) ||
      !Array.isArray(b.files) || b.files.length === 0 || b.files.length > APP_LIMITS.files)
    throw new Error('Invalid application bundle metadata');
  const entry = appPath(b.entry), args = appArguments(b.args), script = appScript(entry, args);
  const seen = new Set(), files = [];
  let total = 0;
  for (const file of b.files) {
    if (!file || typeof file !== 'object' ||
        Object.keys(file).some(key => !['path','size','sha256','base64'].includes(key)))
      throw new Error('Invalid application file metadata');
    const path = appPath(file.path);
    if (seen.has(path) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > APP_LIMITS.file ||
        typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256) ||
        typeof file.base64 !== 'string' || file.base64.length !== 4 * Math.ceil(file.size / 3) ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(file.base64))
      throw new Error(`Invalid application file: ${path}`);
    total += file.size;
    if (total > APP_LIMITS.total) throw new Error('Application files exceed 16 MiB');
    seen.add(path);
  }
  for (const path of seen) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++)
      if (seen.has(parts.slice(0, i).join('/'))) throw new Error('Application file/directory collision');
  }
  if (!seen.has(entry) && !seen.has(entry + '/init.lisp')) throw new Error('Application entry is not included');
  for (const file of b.files) {
    const binary = atob(file.base64), bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    if (bytes.length !== file.size) throw new Error(`Application size mismatch: ${file.path}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
    if (hash !== file.sha256) throw new Error(`Application checksum mismatch: ${file.path}`);
    files.push(/** @type {const} */ ([file.path, bytes]));
  }
  return { name: b.name, version: b.version, entry, args: [...args], files, script };
}
