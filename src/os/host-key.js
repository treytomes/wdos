/**
 * The host key: held, it makes the next key the page's.
 *
 * A program owns the keyboard, so a key the page wants for itself (choosing
 * the disk, say) has to be one no program can ever be given. VirtualBox and
 * other emulators solve that with a host key: while it is held, every chord
 * belongs to the machine around the program, never to the program. The key is
 * Right Ctrl unless a person chose another, because a browser tells it from
 * Left Ctrl (`event.code` is `ControlRight`), so Left Ctrl and every other key
 * stay the programs'. Not every keyboard has one: many laptops put a Copilot
 * key there, and most Macs have none. So the key can be changed: `learn()`
 * takes the next key pressed, and the page keeps the choice in its storage.
 *
 * While the key is held, every other keydown is stopped before the console
 * sees it, whether or not the page has an action for it: a chord a program
 * could see today and not tomorrow, once the page gives it a meaning, would
 * make the key mean nothing. The host key's own presses are stopped too, so a
 * key such as Insert or Menu does nothing else. Its listener is registered
 * before the console's, on the capture phase, which is what makes it first.
 *
 * A chord's action is found by the physical key (`event.code`), not by what it
 * types: with Right Alt as the host key, Windows reads it as AltGr, and AltGr+O
 * types `ó` on some layouts.
 *
 * Focus leaving the window counts as a release: a key let go in another window
 * sends this one no keyup, and a host key that stayed held would swallow every
 * key typed on return.
 */

/** The key when none was chosen, as `KeyboardEvent.code` names it. */
export const HOST_KEY = 'ControlRight';

/** Where the page keeps the chosen key. */
export const HOST_KEY_STORAGE = 'wdos.host-key';

/** Names a person knows a key by, where its code does not say. */
const NAMES = /** @type {Record<string, string>} */ ({
  ControlRight: 'Right Ctrl',
  ControlLeft: 'Left Ctrl',
  AltRight: 'Right Alt',
  AltLeft: 'Left Alt',
  ShiftRight: 'Right Shift',
  ShiftLeft: 'Left Shift',
  MetaRight: 'Right Windows',
  MetaLeft: 'Left Windows',
  ContextMenu: 'Menu',
  CapsLock: 'Caps Lock',
  ScrollLock: 'Scroll Lock',
  NumLock: 'Num Lock',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  PrintScreen: 'Print Screen',
});

/**
 * Keys that may not be the host key: a program needs them, or the system
 * takes them before the page sees their release.
 */
const KEPT = new Set([
  'ControlLeft',
  'AltLeft',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'Enter',
  'NumpadEnter',
  'Escape',
  'Tab',
  'Backspace',
  'Delete',
  'Space',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
]);

/**
 * How a person knows a key.
 *
 * @param {string} code the key, as `KeyboardEvent.code` names it
 * @returns {string} its name: `Right Ctrl`, `Menu`, `F12`
 */
export function keyName(code) {
  return NAMES[code] ?? code.replace(/^(Key|Digit)/u, '');
}

/**
 * Why a key cannot be the host key, or null when it can.
 *
 * @param {{ code?: string, key?: string }} event the key that was pressed
 * @returns {string | null} the reason, as a line ends it, or null
 */
export function hostKeyRefusal(event) {
  const code = event.code ?? '';
  if (code === '') return 'that key does not say which key it is';
  if (KEPT.has(code)) return `${keyName(code)} is the programs'`;
  // A key that types a character is one a program reads.
  if ([...(event.key ?? '')].length === 1) return `${keyName(code)} types, so it is the programs'`;
  return null;
}

/**
 * The host key a person chose before, or the default.
 *
 * @param {Pick<Storage, 'getItem'> | null} storage the page's `localStorage`, or null where it is refused
 * @returns {string} the key's code
 */
export function savedHostKey(storage) {
  try {
    const code = storage?.getItem(HOST_KEY_STORAGE);
    return typeof code === 'string' && hostKeyRefusal({ code }) === null ? code : HOST_KEY;
  } catch {
    return HOST_KEY;
  }
}

/**
 * Keep the host key a person chose.
 *
 * @param {Pick<Storage, 'setItem'> | null} storage the page's `localStorage`, or null
 * @param {string} code the key's code
 * @returns {boolean} whether it was kept for the next visit
 */
export function saveHostKey(storage, code) {
  try {
    storage?.setItem(HOST_KEY_STORAGE, code);
    return storage !== null;
  } catch {
    return false;
  }
}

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
 * What `learn()` answers: the key pressed, why it cannot be the host key, or
 * null when Escape cancelled.
 *
 * @typedef {{ code: string } | { refused: string } | null} Learned
 */

/**
 * The action a chord names: a letter by its physical key, anything else by
 * what it types.
 *
 * @param {KeyEventLike} event the chord's key
 * @returns {string} `o` for the O key on any layout
 */
function actionOf(event) {
  const letter = /^Key([A-Z])$/u.exec(event.code ?? '');
  return letter !== null ? String(letter[1]).toLowerCase(): String(event.key ?? '').toLowerCase();
}

/**
 * Listen for the host key and run the page's chords.
 *
 * @param {object} options what to listen on and what each chord does
 * @param {KeyTarget} options.target where key events arrive
 * @param {Record<string, () => void>} options.actions by the chord's letter: `o` for host+O
 * @param {string} [options.code] the host key, as `KeyboardEvent.code` names it
 * @returns {HostKey} the key
 */
export function listenForHostKey({ target, actions, code = HOST_KEY }) {
  let host = code;
  let held = false;
  /** @type {Set<string>} Chords stay private through release, even after host up. */
  const consumed = new Set();
  /** @type {((learned: Learned) => void) | null} */
  let learning = null;

  const stop = (/** @type {KeyEventLike} */ event) => {
    event.preventDefault?.();
    event.stopImmediatePropagation?.();
  };

  const down = (/** @type {KeyEventLike} */ event) => {
    if (learning !== null) {
      stop(event);
      if (event.repeat === true) return;
      const answer = learning;
      learning = null;
      if (event.code === 'Escape') answer(null);
      else {
        const refusal = hostKeyRefusal(event);
        answer(refusal === null ? { code: String(event.code) } : { refused: refusal });
      }
      return;
    }
    if (event.code === host) {
      held = true;
      stop(event);
      return;
    }
    if (consumed.has(event.code ?? event.key ?? '')) {
      stop(event);
      return;
    }
    if (!held) return;
    stop(event);
    const physical = event.code ?? event.key ?? '';
    if (event.repeat === true || consumed.has(physical)) return;
    consumed.add(physical);
    actions[actionOf(event)]?.();
  };
  const up = (/** @type {KeyEventLike} */ event) => {
    if (consumed.delete(event.code ?? event.key ?? '')) stop(event);
    if (event.code !== host) return;
    held = false;
    stop(event);
  };
  const blur = () => {
    held = false;
    consumed.clear();
  };

  target.addEventListener('keydown', down, true);
  target.addEventListener('keyup', up, true);
  target.addEventListener('blur', blur, true);

  return {
    get held() {
      return held;
    },
    get code() {
      return host;
    },
    set(next) {
      host = next;
      held = false;
      consumed.clear();
    },
    learn() {
      learning?.(null);
      return new Promise((resolve) => {
        learning = resolve;
      });
    },
    dispose() {
      learning?.(null);
      learning = null;
      target.removeEventListener('keydown', down, true);
      target.removeEventListener('keyup', up, true);
      target.removeEventListener('blur', blur, true);
    },
  };
}

/**
 * @typedef {object} HostKey
 * @property {boolean} held whether the key is down now
 * @property {string} code the key, as `KeyboardEvent.code` names it
 * @property {(code: string) => void} set make another key the host key
 * @property {() => Promise<Learned>} learn take the next key pressed, which no program sees
 * @property {() => void} dispose stop listening
 */
