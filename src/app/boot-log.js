/** Bounded host startup diagnostics. Never receives application stdout/input. */
export const BOOT_LIMITS = Object.freeze({ lines: 160, characters: 240 });
const clean = (/** @type {string} */ text) => String(text).replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, BOOT_LIMITS.characters);

/** @param {Document} doc */
export function createBootLog(doc) {
  let root = doc.getElementById('boot');
  if (!root) {
    root = doc.createElement('section'); root.id = 'boot';
    root.style.cssText = 'position:fixed;inset:0;z-index:8;background:#000;color:#bbb;padding:1rem;display:flex;flex-direction:column;font:13px/1.5 monospace';
    const heading = doc.createElement('h1'); heading.textContent = 'Application boot';
    const lines = doc.createElement('div'); lines.id = 'boot-lines';
    lines.setAttribute('role','log'); lines.setAttribute('aria-live','polite');
    lines.style.cssText = 'overflow:auto;flex:1;min-height:0';
    const current = doc.createElement('div'); current.id = 'boot-current'; current.setAttribute('role','status');
    root.append(heading, lines, current); doc.body.append(root);
  }
  const lines = /** @type {HTMLElement} */ (doc.getElementById('boot-lines'));
  const current = /** @type {HTMLElement} */ (doc.getElementById('boot-current'));
  lines.replaceChildren();
  /** @type {{text:string,state:string}[]} */
  const entries = [];
  let stopped = false;
  const log = (/** @type {string} */ text, /** @type {'pending'|'ok'|'fail'} */ state = 'pending') => {
    if (stopped) return;
    const value = clean(text);
    const row = doc.createElement('div'); row.className = `boot-${state}`;
    row.textContent = `[ ${state === 'ok' ? ' OK ' : state === 'fail' ? 'FAIL' : '....'} ] ${value}`;
    entries.push({ text: value, state }); lines.append(row);
    if (entries.length > BOOT_LIMITS.lines) { entries.shift(); lines.firstElementChild?.remove(); }
    lines.scrollTop = lines.scrollHeight;
  };
  const activity = (/** @type {string} */ text) => { if (!stopped) current.textContent = clean(text); };
  root.hidden = false;
  return { log, activity,
    finish(/** @type {string} */ text = 'Application presentation started') {
      if (stopped) return;
      log(text,'ok'); stopped = true; root.hidden = true;
    },
    fail(/** @type {string} */ text) {
      if (stopped) return;
      log(text,'fail'); activity('Startup failed; see the error below.'); stopped = true; root.hidden = false;
    },
    dispose() { stopped = true; },
    snapshot() { return entries.map(entry => ({ ...entry })); },
  };
}

/** Data-only presentation readiness; no output-string scanning or VM queries.
 * @param {import('../display/index.js').DisplaySystem} screen */
export function applicationPresented(screen) {
  const text = screen.text;
  if (text?.consoleInput.selection === 2 || text?.inputActive ||
      (text && (text.column !== 0 || text.row !== 0))) return true;
  for (let slot = 0; slot < Math.min(7, screen.manager.layerCount); slot++)
    if (slot !== 3 && screen.display(slot).mode !== 0) return true;
  return false;
}
