/**
 * The host key: Right Ctrl, held, makes the next key the page's.
 *
 * A program owns the keyboard, so a key the page wants for itself (choosing
 * the disk, say) has to be one no program can ever be given. VirtualBox and
 * other emulators solve that with a host key: while it is held, every chord
 * belongs to the machine around the program, never to the program. Here the
 * host key is Right Ctrl, because a browser tells it from Left Ctrl
 * (`event.code` is `ControlRight`), so Left Ctrl and every other key stay the
 * programs'. Most Mac keyboards have no Right Ctrl; a Mac needs another key,
 * which TODO-TAURI.md, section 3, leaves for later.
 *
 * While the key is held, every other keydown is stopped before the console
 * sees it, whether or not the page has an action for it: a chord a program
 * could see today and not tomorrow, once the page gives it a meaning, would
 * make the key mean nothing. Its listener is registered before the console's,
 * on the capture phase, which is what makes it first.
 *
 * Focus leaving the window counts as a release: a key let go in another window
 * sends this one no keyup, and a host key that stayed held would swallow every
 * key typed on return.
 */

/** The key, as `KeyboardEvent.code` names it. */
export const HOST_KEY = 'ControlRight';

/** How the page names the key to a person. */
export const HOST_KEY_NAME = 'Right Ctrl';

/**
 * The surface the key listens on: `window` in the page, a fake in a pace.
 *
 * @typedef {object} KeyTarget
 * @property {(type: string, listener: (event: any) => void, capture?: boolean) => void} addEventListener
 * @property {(type: string, listener: (event: any) => void, capture?: boolean) => void} removeEventListener
 */

/**
 * The part of a keyboard event the key reads.
 *
 * @typedef {object} KeyEventLike
 * @property {string} [code] which physical key
 * @property {string} [key] what it types
 * @property {boolean} [repeat] whether it is the key repeating
 * @property {() => void} [preventDefault]
 * @property {() => void} [stopImmediatePropagation]
 */

/**
 * Listen for the host key and run the page's chords.
 *
 * @param {object} options what to listen on and what each chord does
 * @param {KeyTarget} options.target where key events arrive
 * @param {Record<string, () => void>} options.actions by the key's lowercase `key`: `o` for host+O
 * @returns {{ readonly held: boolean, dispose: () => void }} whether the key is down now, and a way to stop
 */
export function listenForHostKey({ target, actions }) {
  let held = false;

  const down = (/** @type {KeyEventLike} */ event) => {
    if (event.code === HOST_KEY) {
      held = true;
      return;
    }
    if (!held) return;
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
    if (event.repeat === true) return;
    actions[String(event.key ?? '').toLowerCase()]?.();
  };
  const up = (/** @type {KeyEventLike} */ event) => {
    if (event.code === HOST_KEY) held = false;
  };
  const blur = () => {
    held = false;
  };

  target.addEventListener('keydown', down, true);
  target.addEventListener('keyup', up, true);
  target.addEventListener('blur', blur, true);

  return {
    get held() {
      return held;
    },
    dispose() {
      target.removeEventListener('keydown', down, true);
      target.removeEventListener('keyup', up, true);
      target.removeEventListener('blur', blur, true);
    },
  };
}
