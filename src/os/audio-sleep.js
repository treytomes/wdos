import { invokeNative } from './native.js';

/** @typedef {{generation:number,sleeping:boolean,status:string}} SleepSnapshot */
/** @param {unknown} value native payload @returns {value is SleepSnapshot} */
export function validSleepSnapshot(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = /** @type {SleepSnapshot} */ (value);
  return Object.keys(v).sort().join(',') === 'generation,sleeping,status'
    && Number.isSafeInteger(v.generation) && v.generation >= 0
    && typeof v.sleeping === 'boolean'
    && ['initializing', 'ready', 'ack-timeout', 'unavailable', 'unsupported'].includes(v.status)
    && (!v.sleeping || v.generation > 0);
}

/** Restricted transport, not a power action or arbitrary event/command bridge. */
export const nativeAudioSleep = {
  /** @param {(value:unknown)=>void} receive */
  async listen(receive) {
    const listen = /** @type {any} */ (globalThis).__TAURI__?.event?.listen;
    if (typeof listen !== 'function') throw new Error('Audio sleep listener unavailable');
    return /** @type {()=>void} */ (await listen('wdos://audio-sleep',
      (/** @type {{payload:unknown}} */ event) => receive(event.payload)));
  },
  snapshot: () => invokeNative('audio_sleep_snapshot'),
  /** @param {number} generation */
  ack: generation => {
    if (!Number.isSafeInteger(generation) || generation <= 0) {
      return Promise.reject(new Error('Invalid audio sleep acknowledgement generation'));
    }
    return invokeNative('audio_sleep_ack', { generation });
  },
};

/** @template T @param {Promise<T>} pending @returns {Promise<T>} */
function bounded(pending) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Audio sleep handshake timed out')), 4000);
    pending.then(value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); });
  });
}

/**
 * Subscribe then snapshot: stale responses cannot overwrite a newer event.
 * Gate activation until that handshake finishes; cancellation precedes ACK.
 * @param {import('./audio-backend.js').PageAudio} page
 * @param {(status:string)=>void} report visible honest bridge diagnostic
 * @param {typeof nativeAudioSleep} [transport]
 * @returns {Promise<()=>void>} teardown
 */
export async function connectAudioSleep(page, report, transport = nativeAudioSleep) {
  let closed = false;
  let generation = -1;
  let sleeping = false;
  let acknowledged = -1;
  /** @type {()=>void} */
  let unlisten = () => {};
  page.setSystemSleeping(true);
  /** @param {unknown} value */
  const receive = value => {
    if (closed) return;
    if (!validSleepSnapshot(value)) { report('invalid-payload'); return; }
    if (value.generation < generation) return;
    if (value.generation === generation && value.sleeping !== sleeping) {
      report('invalid-continuity'); return;
    }
    generation = value.generation;
    sleeping = value.sleeping;
    if (value.status !== 'initializing') page.setSystemSleeping(sleeping);
    report(value.status);
    if (sleeping && acknowledged !== generation) {
      acknowledged = generation;
      // notify/stop/disconnect above have already run, with no awaited task.
      transport.ack(generation).then(accepted => {
        if (!closed && accepted !== true) report('ack-refused');
      }, () => { if (!closed) report('ack-failed'); });
    }
  };
  try {
    unlisten = await bounded(transport.listen(receive).then(close => {
      if (closed) close(); // timed-out registration must not leak a late listener
      return close;
    }));
    receive(await bounded(transport.snapshot()));
    if (generation < 0) throw new Error('No valid audio sleep snapshot');
  } catch {
    if (generation < 0) { unlisten(); closed = true; }
    // Do not clear a real sleep observed while the handshake was failing.
    if (generation < 0) page.setSystemSleeping(false);
    report('unavailable');
  }
  return () => {
    if (closed) return;
    closed = true;
    page.setSystemSleeping(true); // cancel before removing the listener
    unlisten();
  };
}
