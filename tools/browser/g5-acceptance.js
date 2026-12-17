/** Developer-only evidence ledger. Human reports never self-certify native gates. */
export const G5_GATES = Object.freeze([
  ['host', 'Host Save: prompt/download, repeats/releases/custom key, busy refusal'],
  ['geometry', 'Geometry: resize/zoom/DPR, fractional/partial/zero cells'],
  ['pointer', 'Pointer/wheel: outside release/chords/loss/native units'],
  ['secondary', 'Secondary: physical menu ordering/chrome/scope exclusions'],
  ['ime', 'Installed IME/layout: candidates/preedit/final/cancel/dead keys'],
  ['paste', 'Human paste/replacement: scalar payload/range/revision/refusal'],
  ['recovery', 'Mixed VM: chronology/focus/zero-page/Escape/cleanup'],
  ['engines', 'Required Ubuntu Chromium and independently isolated Tauri/WebKit'],
].map(([id, title]) => Object.freeze({ id: /** @type {string} */ (id), title })));

/** @param {unknown} value copied diagnostics @param {number} limit byte-independent JSON character bound */
export function copyEvidence(value, limit = 64000) {
  const text = JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);
  if (text.length > limit) throw new RangeError('Evidence exceeds 64KiB per record; take a smaller snapshot');
  return JSON.parse(text);
}

export function createLedger() {
  /** @type {object[]} */ const records = [];
  return {
    /** @param {{gate:string, result:string, proof:string, conditions:string, observation:string, snapshot:unknown}} row */
    record(row) {
      if (!G5_GATES.some(g => g.id === row.gate)) throw new Error('Unknown G5 gate');
      if (!['pending', 'pass', 'fail', 'unavailable'].includes(row.result)) throw new Error('Unknown result');
      if (!['human-physical', 'trusted-DOM-tool', 'DOM-style-emulation', 'headless'].includes(row.proof))
        throw new Error('Unknown proof level');
      if (!row.conditions.trim() || !row.observation.trim()) throw new Error('Conditions and observations are required');
      if (row.conditions.length > 2000 || row.observation.length > 4000) throw new Error('Record too long');
      if (records.length === 32) throw new Error('32-record limit; copy diagnostics and reload');
      // A tool pass is explicitly NOT a physical pass. Even human reports require
      // parent review across the applicable matrix, not automatic TODO changes.
      records.push(copyEvidence({ ...row, at: new Date().toISOString(), reviewed: false }));
    },
    snapshot() { return copyEvidence({ certification: 'pending parent review', records }, 3 * 1024 * 1024); },
  };
}

/** Attach only to the owned developer page. No persistence, clipboard or download. */
export function mountAcceptance(
  /** @type {HTMLElement} */ root,
  /** @type {() => unknown} */ snapshot) {
  const ledger = createLedger();
  root.innerHTML = `<summary>G5 evidence dashboard — manual observations, no automatic certification</summary>
<p>Record OS/engine/version, hardware, layout/installed IME, DPR/zoom, physical gesture order and limitations.
Copy only non-sensitive diagnostics manually. No clipboard APIs/storage/export downloads.</p>
<select data-gate aria-label="G5 gate"></select>
<select data-result aria-label="Result"><option>pending</option><option>pass</option><option>fail</option><option>unavailable</option></select>
<select data-proof aria-label="Proof level"><option>human-physical</option><option>trusted-DOM-tool</option><option>DOM-style-emulation</option><option>headless</option></select>
<input data-conditions maxlength="2000" placeholder="OS, engine/version, hardware, layout/IME, scale, gesture" aria-label="Test conditions">
<input data-observation maxlength="4000" placeholder="Exact observation, expected vs actual; unavailable variants" aria-label="Observation">
<button data-record>Record observation + snapshot</button><button data-snapshot>Snapshot only</button>
<textarea data-output readonly rows="8" aria-label="Copied diagnostics"></textarea>`;
  const select = /** @type {HTMLSelectElement} */ (root.querySelector('[data-gate]'));
  for (const gate of G5_GATES) {
    const option = document.createElement('option'); option.value = gate.id;
    option.textContent = gate.title ?? gate.id; select.appendChild(option);
  }
  const output = /** @type {HTMLTextAreaElement} */ (root.querySelector('[data-output]'));
  const value = (/** @type {string} */ attr) =>
    /** @type {HTMLInputElement} */ (root.querySelector(`[data-${attr}]`)).value;
  root.querySelector('[data-record]')?.addEventListener('click', () => {
    try {
      ledger.record({ gate: select.value, result: value('result'), proof: value('proof'),
        conditions: value('conditions'), observation: value('observation'), snapshot: snapshot() });
      output.value = JSON.stringify(ledger.snapshot(), null, 2);
    } catch (error) { output.value = String(error); }
  });
  root.querySelector('[data-snapshot]')?.addEventListener('click', () => {
    output.value = JSON.stringify(copyEvidence(snapshot()), null, 2);
  });
  return ledger;
}
