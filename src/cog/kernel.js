/**
 * A kernel image whose prompt speaks cog-lisp: TODO.md Track E, E3.
 *
 * It runs on the ABI as every kernel does. It prints through `write_cells`,
 * reads through `read_line` at the console's caret, and reaches the files
 * through the numbered file calls (`src/cog/system.js`), so a machine boots it
 * as it boots the compiled REPL, and the page chooses between the two.
 *
 * The prompt behaves as cog-lisp's own REPL does (`LispRepl` in cog-lisp's
 * `src/coglisp-shell.st`):
 *
 * - `> ` is printed only when no datum is open, and a line that leaves one open
 *   is read on to the next;
 * - each datum runs as soon as it is complete, inside an `abort` restart back to
 *   the prompt;
 * - a value is echoed in `write`'s form unless it is unspecified, so a
 *   definition echoes its name;
 * - a failure prints `error: <words>`, and a read error drops the rest of what
 *   was typed.
 *
 * A file call that answers late stops the datum, not the machine. The datum is
 * evaluated again on the next tick, and its file calls replay from the log.
 * What it printed before it stopped is dropped, and the attempt that finishes
 * prints all of it, so nothing shows twice. Each datum has a log of its own,
 * so the data before it on the line are not run again.
 */

import { bannerLine } from '../config.js';
import { SYMBOL_SCAN, symbolSnapshot } from '../input/editor-tokens.js';
import { presentationSnapshot, presentationColor } from '../input/presentation.js';
import { rgba } from '../display/color.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';
import { CONSOLE_CONTROL as CONTROL } from '../fs/control.js';
import { createCog, describe } from './index.js';
import { CogError, Exit, Interrupt, Pending, Reboot, Uncaught } from './errors.js';
import { writeString } from './printer.js';
import { read } from './reader.js';
import { INIT_PATH } from './programs.js';
import { FileFailure, HostFiles, installSystem } from './system.js';
import { EOF, HashTable, InputPort, MString, Pair, Procedure, UNSPECIFIED, sym } from './values.js';

/** What the prompt answers `command-line`: the language's name, as cog-lisp's does. */
export const COG_KERNEL = Object.freeze({ name: 'cog-lisp' });

/**
 * The language's own files, which a page serves beside its modules and hands
 * the kernel through `readLib`: the macro expander, the built-in libraries
 * loaded at boot (color and console events included), the built-ins' documentation, and the libraries `(require 'cl)`, `(require 'test)`,
 * `(require 'pretty)`, `(require 'net)`, `(require 'regex)`, `(require 'xml)`, `(require 'raster)` and `(require 'zip)` load.
 */
export const COG_LIBRARY = Object.freeze([
  'lib/console-view.lisp',
  'lib/view-svg.lisp',
  'lib/editor-file.lisp',
  'lib/utf8.lisp',
  'lib/file-data.lisp',
  'lib/grfon.lisp',
  'lib/dotenv.lisp',
  'lib/sexp.lisp',
  'lib/random.lisp',
  'lib/data-table.lisp',
  'lib/sha256.lisp',
  'lib/vector-math.lisp',
  'lib/compiler/syntax-rules.lisp',
  'lib/core.lisp',
  'lib/format.lisp',
  'lib/json.lisp',
  'lib/color.lisp',
  'lib/binary.lisp',
  'lib/audio.lisp',
  'lib/audio-synth.lisp',
  'lib/sfx.lisp',
  'lib/console-event.lisp',
  'lib/input-event.lisp',
  'lib/display.lisp',
  'lib/console-ui.lisp',
  'lib/console-ui/init.lisp',
  'lib/console-ui/application.lisp',
  'lib/console-ui/controls.lisp',
  'lib/console-ui/markdown.lisp',
  'lib/console-ui/markdown-rows.lisp',
  'lib/console-ui/radio.lisp',
  'lib/console-ui/checkbox.lisp',
  'lib/console-ui/textbox.lisp',
  'lib/console-ui/text-editor.lisp',
  'lib/console-ui/editor-model.lisp',
  'lib/console-ui/editor-buffer.lisp',
  'lib/console-ui/editor-view.lisp',
  'lib/console-ui/editor-navigation.lisp',
  'lib/console-ui/editor-search.lisp',
  'lib/console-ui/editor-syntax.lisp',
  'lib/console-ui/text-input.lisp',
  'lib/console-ui/editor-clipboard.lisp',
  'lib/console-ui/dialog.lisp',
  'lib/console-ui/file-selection.lisp',
  'lib/console-ui/events.lisp',
  'lib/console-ui/geometry.lisp',
  'lib/console-ui/views.lisp',
  'lib/console-ui/menu.lisp',
  'lib/console-ui/menu-bar.lisp',
  'lib/prompt.lisp',
  'lib/cl.lisp',
  'lib/test.lisp',
  'lib/pretty.lisp',
  'lib/xml.lisp',
  'lib/raster.lisp',
  'lib/svg.lisp',
  'lib/tiled.lisp',
  'lib/clipboard.lisp',
  'lib/toast.lisp',
  'lib/system/toast-service.lisp',
  'lib/net.lisp',
  'lib/sql.lisp',
  'lib/proc.lisp',
  'lib/zip.lisp',
  'lib/zip/reader.lisp',
  'lib/zip/inventory.lisp',
  'lib/zip/crc32.lisp',
  'lib/zip/native.lisp',
  'lib/zip/inflate.lisp',
  'lib/zip/payload.lisp',
  'lib/zip/safe.lisp',
  'lib/zip/progress.lisp',
  'lib/zip/zip.lisp',
  'lib/regex.lisp',
  'lib/documentation.lisp',
]);

/**
 * The example programs, which a page serves beside its `lib/` and seeds at
 * `/usr/examples`, so `(load "/usr/examples/lists.lisp")` runs one at the
 * prompt. Each ends with what it prints, which the examples paces hold it to.
 */
export const COG_EXAMPLES = Object.freeze([
  'docs/examples/console-ui.lisp',
  'docs/examples/zip-local.lisp',
  'docs/examples/zip-download.lisp',
  'docs/examples/console-drawing.lisp',
  'docs/examples/finite-frames.lisp',
  'docs/examples/program-text.lisp',
  'docs/examples/pixel-shapes.lisp',
  'docs/examples/pixel-points.lisp',
  'docs/examples/pixel-curves.lisp',
  'docs/examples/rgba-image.lisp',
  'docs/examples/raster-tile.lisp',
  'docs/examples/raster-strokes.lisp',
  'docs/examples/svg-validate.lisp',
  'docs/examples/svg-tiles.lisp',
  'docs/examples/tiled-map.lisp',
  'docs/examples/view-svg.lisp',
  'docs/examples/svg-sprites.lisp',
  'docs/examples/clipboard-copy.lisp',
  'docs/examples/clipboard-read.lisp',
  'docs/examples/clipboard-smoke.lisp',
  'docs/examples/system-toasts.lisp',
  'docs/examples/jrpg-scene.lisp',
  'docs/examples/bitmap-images.lisp',
  'docs/examples/bitmap-png.lisp',
  'docs/examples/bitmap-png-draw.lisp',
  'docs/examples/sprite-bounds.lisp',
  'docs/examples/sprite-animation.lisp',
  'docs/examples/tile-map.lisp',
  'docs/examples/tile-composition.lisp',
  'docs/examples/offscreen-reuse.lisp',
  'docs/examples/offscreen-capture.lisp',
  'docs/examples/display-demo.lisp',
  'docs/examples/display-demo-ui.lisp',
  'docs/examples/keyboard-inspectors.lisp',
  'docs/examples/unicode-buffer.lisp',
  'docs/examples/input-mixed-devices.lisp',
  'docs/examples/input-native-acceptance.lisp',
  'docs/examples/host-save-context.lisp',
  'docs/examples/input-secondary-click.lisp',
  'docs/examples/prompt-settings.lisp',
  'docs/examples/binary-octets.lisp',
  'docs/examples/cli-arguments.lisp',
  'docs/examples/cli-stdin.lisp',
  'docs/examples/audio-tone.lisp',
  'docs/examples/audio-overlap.lisp',
  'docs/examples/audio-status.lisp',
  'docs/examples/audio-voice-control.lisp',
  'docs/examples/audio-voice-completion.lisp',
  'docs/examples/audio-longform.lisp',
  'docs/examples/audio-master-volume.lisp',
  'docs/examples/audio-stream.lisp',
  'docs/examples/audio-stream-underrun.lisp',
  'docs/examples/audio-seeded.lisp',
  'docs/examples/audio-seeded-play.lisp',
  'docs/examples/audio-extended.lisp',
  'docs/examples/audio-extended-play.lisp',
  'docs/examples/console-backdrop-init.lisp',
  'docs/examples/pointer-inspector.lisp',
  'docs/examples/pointer-console-draw.lisp',
  'docs/examples/pointer-wheel-units.lisp',
  'docs/examples/lists.lisp',
  'docs/examples/strings.lisp',
  'docs/examples/vectors.lisp',
  'docs/examples/numbers.lisp',
  'docs/examples/hash-tables.lisp',
  'docs/examples/records.lisp',
  'docs/examples/control.lisp',
  'docs/examples/conditions.lisp',
  'docs/examples/macros.lisp',
  'docs/examples/format.lisp',
  'docs/examples/json.lisp',
  'docs/examples/regex.lisp',
  'docs/examples/files.lisp',
  'docs/examples/shapes.lisp',
  'docs/examples/using-a-library.lisp',
  'docs/examples/testing.lisp',
  'docs/examples/pretty.lisp',
  'docs/examples/xml-read.lisp',
  'docs/examples/xml-roundtrip.lisp',
  'docs/examples/common-lisp.lisp',
  'docs/examples/records-db.lisp',
  'docs/examples/net.lisp',
  'docs/examples/sql.lisp',
  'docs/examples/proc.lisp',
]);

/**
 * Where an example is seeded on the machine: `docs/examples/x.lisp` at
 * `/usr/examples/x.lisp`, under the system's own folder as Unix keeps it.
 *
 * @param {string} path the example's path in the repository
 * @returns {string} its path on the machine
 */
export function examplePath(path) {
  return `/usr/examples/${path.slice(path.lastIndexOf('/') + 1)}`;
}

/** Where `read_line` writes a typed line. */
const LINE_AT = 0x1000;

/** The longest line `read_line` hands over. */
const LINE_CAPACITY = 0x1000;

/** Where output is staged for `write_cells`, after the file arena. */
const OUT_AT = 0x3000;

/** How many cells one `write_cells` call prints. */
const OUT_CAPACITY = 0x1000;

/** How long one datum may run before it is interrupted, in milliseconds. */
const TIME_BUDGET_MS = 5000;

/**
 * Options for the kernel.
 *
 * @typedef {object} CogKernelOptions
 * @property {string | null} [init] a file to load at boot, when it is there:
 *   `/etc/init.lisp` unless a caller says otherwise; null loads nothing
 * @property {number} [timeBudgetMs] how long one datum may run
 * @property {string} [homeSource] cached mounted source; defaults to neutral "home"
 * @property {(state:'prompt'|'continuation'|'executing')=>void} [onReplState] private page lifecycle (not image support)
 * @property {(status:number)=>void} [onExit] explicit exit only, after Host cleanup; never reboot/errors
 * @property {string} [libRoot] where `lib/` is, for `require` and the macro expander
 * @property {(path: string) => string} [readLib] reads a file under `libRoot`, which
 *   lives with the page rather than on the machine's disk
 * @property {import('../config.js').AppConfig} [config] the app's name and version,
 *   which the boot header prints
 */

/**
 * The state a running prompt keeps between ticks.
 *
 * @typedef {object} PromptState
 * @property {import('./interpreter.js').Interpreter} interp the session
 * @property {HostFiles} files the machine's files, as the session's hooks
 * @property {string} buffer typed text not yet evaluated: an open datum, or the
 *   data after the one that is waiting
 * @property {boolean} waiting whether the first datum in `buffer` stopped on a
 *   file call and is to be run again
 * @property {string[]} printed what the running datum has printed so far
 * @property {boolean} headless whether the console has no line editor
 * @property {boolean} prompted whether the prompt for the next line is printed
 * @property {readonly string[]} symbols transient trusted completion snapshot
 * @property {number} envWidth logical width at this point in the datum/journal
 * @property {(() => void) | null} settingsReplay restore builtin environment slots before replay, never host presentation
 * @property {Procedure} promptPlan trusted bounded built-in template planner
 * @property {Procedure} promptSettings trusted current-environment accessor
 * @property {Procedure} promptHomeSource trusted transient home-source accessor
 * @property {Procedure} promptBackgroundLight trusted pure contrast calculation
 * @property {Procedure | null} promptBackdrop trusted host getter captured before user init
 * @property {Procedure} presentationWire protected data-only presentation snapshot
 * @property {unknown} presentationMetadata acquisition snapshot, never per-key VM work
 */

/**
 * Print text at the console's caret, a cell per character: one past 0xFF is
 * drawn as `?`, as the console draws it.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {string} text the text
 * @returns {void}
 */
function print(host, text) {
  for (let at = 0; at < text.length; at += OUT_CAPACITY) {
    const chunk = text.slice(at, at + OUT_CAPACITY);
    for (let i = 0; i < chunk.length; i += 1) {
      const code = chunk.charCodeAt(i);
      host.memory.writeU8(OUT_AT + i, code > 0xff ? 0x3f : code);
    }
    host.syscall(SYSCALL.write_cells, OUT_AT, chunk.length);
  }
}

/**
 * A cog-lisp prompt as a kernel image.
 *
 * @param {CogKernelOptions} [options] how to boot it
 * @returns {import('../os/index.js').KernelImage} the kernel
 */
export function createCogKernel(options = {}) {
  if (options.config === undefined) {
    throw new Error("createCogKernel needs options.config: the app's name and version");
  }
  const header = bannerLine(options.config);
  const budget = options.timeBudgetMs ?? TIME_BUDGET_MS;
  const libRoot = options.libRoot ?? 'lib';
  /** @type {PromptState | null} */
  let state = null;
  let homeInitPending = false;
  let booting = true;
  let homeSource = options.homeSource ?? 'home';
  /** Captured before user code, never resolved through a redefined binding.
   * @type {import('./values.js').Value | undefined}
   */
  let setHomeSource;
  /** @param {PromptState} s session */
  const syncHomeSource = (s) => {
    // The prompt agent supplies this internal hook. Older/minimal kernels keep
    // working without it; no public Lisp source is evaluated to deliver metadata.
    if (setHomeSource !== undefined) s.interp.apply(setHomeSource, [new MString(homeSource)]);
  };

  /**
   * Print. As cog-lisp's REPL does, nothing is added to start a row: output a
   * program leaves unfinished runs straight into the value or the prompt.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @param {string} text what to print
   * @returns {void}
   */
  const say = (host, s, text) => {
    if (text.length === 0) return;
    syncEnvironment(host, s);
    print(host, text);
  };

  /** @param {import('../os/host.js').Host} host console host @param {PromptState} s VM session */
  const syncEnvironment = (host, s) => {
    const env = s.interp.globals.get(sym('*env*'))?.value;
    const entry = env instanceof HashTable ? [...env.map.values()].find((e) => e.key === sym('tab-width')) : undefined;
    const value = entry?.value;
    const width = typeof value === 'bigint' && value > 0n ? Number(value > 1073741823n ? 1073741823n : value) : 8;
    if (width === s.envWidth) return;
    // A replay must neither change an already-delivered host environment nor
    // print its old prefix again. New delivery still flushes before the change.
    s.files.syncEnvironment(width, (replayed) => {
      if (!replayed && s.printed.length > 0) print(host, s.printed.join(''));
      s.printed = [];
    });
    s.envWidth = width;
  };

  /** Snapshot only the four builtin data-settings slots, not arbitrary heap
   * mutations. Standard setters replace their copied data; this is a shallow
   * entry/binding checkpoint, not an environment transaction or a deep copy.
   * @param {PromptState} s current reference session @returns {()=>void} retry undo */
  const checkpointSettings = (s) => {
    const name = sym('*env*'), binding = s.interp.globals.get(name);
    const initialWidth=s.envWidth;
    const value = binding?.value, bound = binding?.bound ?? false, macro = binding?.macro ?? null;
    const table = value instanceof HashTable ? value : null;
    const keys = [sym('tab-width'), sym('bitmap-limit'), sym('prompt'), sym('presentation')];
    /** @type {Array<readonly [unknown, {key:unknown,value:unknown}]>} */
    const entries = [];
    if (table) for (const [key, entry] of table.map) {
      if (keys.includes(entry.key)) entries.push([key, {key:entry.key,value:entry.value}]);
      if (entries.length === keys.length) break;
    }
    return () => {
      if (binding) {
        binding.value = value; binding.bound = bound;
        binding.macro = macro;
        s.interp.globals.set(name, binding);
      } else s.interp.globals.delete(name);
      if (table) {
        for (const [key, entry] of table.map) if (keys.includes(entry.key)) table.map.delete(key);
        for (const [key, entry] of entries) table.map.set(key, {key:entry.key,value:entry.value});
      }
      // Rewind the logical tracker, not host presentation. The shared syscall
      // journal prevents repeated delivery while replay visits each old change.
      s.envWidth=initialWidth;
    };
  };

  /**
   * Print the prompt, when no datum is left open.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @returns {void}
   */
  /** @param {PromptState} s session @returns {unknown} bounded trusted metadata */
  const presentation = (s) => {
    let backdrop = false;
    try { if (s.promptBackdrop !== null) backdrop = s.interp.apply(s.promptBackdrop, []); } catch { /* plain fallback */ }
    try {
      const value = s.interp.apply(s.presentationWire, [new MString(s.buffer.length <= 16384 ? s.buffer : ' '.repeat(8193)), backdrop]);
      return value instanceof MString ? JSON.parse(value.text) : undefined;
    } catch { return undefined; }
  };
  /** Final semantic reporting only, never ordinary display/string inspection.
   * @param {import('../os/host.js').Host} host target @param {PromptState} s session
   * @param {string} role semantic role @param {string} text exact existing span */
  const reportSpan = (host, s, role, text) => {
    s.files.beginLine(); // Outside the now-finished datum's replay journal.
    const deadline = s.interp.deadline;
    // The original condition is already caught. Protected bounded acquisition
    // must not inherit an exhausted application time budget.
    s.interp.deadline = null;
    let settings;
    try { settings = presentationSnapshot(presentation(s)); }
    finally { s.interp.deadline = deadline; }
    /** @type {Uint8Array | undefined} */ let saved;
    const restore = () => {
      if (!saved) return;
      try { s.files.consoleControl(CONTROL.setColors, saved.slice(8, 16)); s.files.flushConsole(); } catch { /* independent restoration */ }
      try { s.files.consoleControl(CONTROL.setInverse, saved.slice(16, 20)); s.files.flushConsole(); } catch { /* no recursive report */ }
    };
    try {
      try { s.files.flushConsole(); } catch { /* first deferred refusal is consumed once */ }
      if (settings?.diagnostics) {
        try {
          saved = s.files.consoleControl(CONTROL.getState, new Uint8Array(32));
          const inverse = new DataView(saved.buffer, saved.byteOffset, saved.byteLength).getUint32(16, true);
          const colors = saved.slice(8, 16);
          const background = inverse === 0 ? colors.slice(4, 8) : colors.slice(0, 4);
          const accent = presentationColor(settings, role, rgba(background[0] ?? 0, background[1] ?? 0, background[2] ?? 0, background[3] ?? 255));
          if (accent) {
            s.files.consoleControl(CONTROL.setInverse, new Uint8Array(4));
            s.files.consoleControl(CONTROL.setColors, Uint8Array.of(accent.r, accent.g, accent.b, accent.a, ...background));
            s.files.flushConsole();
          }
        } catch {
          restore();
        }
      }
      say(host, s, text);
    } finally {
      restore();
    }
  };
  /** @param {import('../os/host.js').Host} host terminal @param {PromptState} s session */
  const prompt = (host, s) => {
    options.onReplState?.(s.buffer.trim() === '' ? 'prompt' : 'continuation');
    s.presentationMetadata = presentation(s);
    const names = [];
    let scanned = 0;
    for (const [name, cell] of s.interp.globals) {
      if (scanned++ === SYMBOL_SCAN) break;
      if (cell.bound || cell.macro !== null) names.push(name.name);
    }
    s.symbols = s.buffer.trim() === '' && scanned <= SYMBOL_SCAN ? symbolSnapshot(names) : [];
    if (s.buffer.trim() === '') {
      // Prompt controls are outside the datum's replay log. A recorder without
      // presentation state keeps the plain marker, as piped transcripts do.
      s.files.beginLine();
      let saved;
      try { saved = s.files.consoleControl(CONTROL.getState, new Uint8Array(32)); }
      catch (error) {
        if (!(error instanceof FileFailure || error instanceof CogError)) throw error;
      }
      const settings = s.interp.apply(s.promptSettings, []);
      const geometry = saved === undefined ? undefined : new DataView(saved.buffer, saved.byteOffset, saved.byteLength);
      const width = geometry?.getUint32(28, true) ?? 0;
      const budget = geometry === undefined ? false : BigInt(width === 0 ? 0 : Math.max(0, Math.min(80,
        width - geometry.getUint32(0, true) % width - 1)));
      const plan = settings === false ? false : s.interp.apply(s.promptPlan, [
        settings, new MString(s.files.cwd), s.interp.apply(s.promptHomeSource, []),
        budget, 0n,
      ]);
      if (plan instanceof Pair) {
        const colors = saved?.slice(8, 16);
        try {
          if (saved !== undefined) s.files.consoleControl(CONTROL.setInverse, new Uint8Array(4));
          for (let xs = plan; xs instanceof Pair; xs = xs.cdr) {
            const [text, foreground, background] = /** @type {any[]} */ (xs.car);
            if (!(text instanceof MString) || text.text === '') continue;
            if (colors !== undefined) {
              const packet = colors.slice();
              if (foreground !== false) packet.set(foreground.fields.map(Number), 0);
              if (background !== false) packet.set(background.fields.map(Number), 4);
              s.files.consoleControl(CONTROL.setColors, packet);
            }
            say(host, s, text.text);
          }
        } finally {
          if (saved !== undefined && colors !== undefined) {
            s.files.consoleControl(CONTROL.setColors, colors);
            s.files.consoleControl(CONTROL.setInverse, saved.slice(16, 20));
            s.files.flushConsole();
          }
        }
      } else if (saved === undefined) say(host, s, '> ');
      else {
        const view = new DataView(saved.buffer, saved.byteOffset, saved.byteLength);
        const width = view.getUint32(28, true);
        const column = view.getUint32(0, true);
        const room = width === 0 ? 0 : Math.min(32, width - column % width - 1);
        const capacity = room - 4; // brackets, marker and trailing space
        let path = [...s.files.cwd].map((ch) => /^[ -~]$/u.test(ch) && ch !== '[' && ch !== ']' ? ch : '?').join('');
        if (path.length > capacity) path = capacity >= 4 ? `...${path.slice(-(capacity - 3))}` : '';
        const label = capacity >= 1 && path !== '' ? `[${path}]> ` : '> ';
        const colors = saved.slice(8, 16);
        // Only the default accent consults the host-backed private getter.
        // Capture it before user init, so redefining public drawing procedures
        // cannot install a callback in prompt rendering. F2 owns this getter.
        let backdrop = false;
        if (colors[7] !== 255 && s.promptBackdrop !== null) {
          try { backdrop = s.interp.apply(s.promptBackdrop, []); }
          catch { /* Capability fallback while F2 is absent: opaque black. */ }
        }
        const light = s.interp.apply(s.promptBackgroundLight, [Array.from(colors, BigInt), backdrop]) === true;
        const accent = colors.slice();
        accent.set(light ? [0, 0, 170, 255] : [85, 255, 255, 255]);
        try {
          s.files.consoleControl(CONTROL.setInverse, new Uint8Array(4));
          s.files.consoleControl(CONTROL.setColors, accent);
          say(host, s, label);
        } finally {
          s.files.consoleControl(CONTROL.setColors, colors);
          s.files.consoleControl(CONTROL.setInverse, saved.slice(16, 20));
          s.files.flushConsole();
        }
      }
    }
    s.prompted = true;
  };

  /**
   * Evaluate the complete data at the front of the buffer, one at a time.
   * Stops at an open datum, keeping it for the next line, and at a datum whose
   * file call is out, keeping it and what follows for the next tick.
   *
   * @param {import('../os/host.js').Host} host the syscall surface
   * @param {PromptState} s the prompt
   * @returns {void}
   */
  const process = (host, s) => {
    options.onReplState?.('executing');
    while (!host.halted) {
      const port = new InputPort(s.buffer);
      let datum;
      try {
        datum = read(port);
      } catch (error) {
        if (error instanceof CogError && error.incomplete) return;
        if (!(error instanceof CogError)) throw error;
        reportSpan(host, s, 'error', 'error: ');
        say(host, s, `${error.message}\n`);
        s.buffer = '';
        return;
      }
      if (datum === EOF) {
        s.buffer = '';
        return;
      }

      if (s.waiting) {
        s.settingsReplay?.();
        s.files.retryLine();
      } else {
        s.files.beginLine();
        s.settingsReplay = checkpointSettings(s);
      }
      s.printed = [];
      s.interp.deadline = s.interp.now() + budget;
      s.interp.calls = 0;
      try {
        const { value } = s.interp.withAbort(() => {
          const result = s.interp.evalTop(datum);
          try { s.files.flushConsole(); }
          catch (error) {
            if (error instanceof FileFailure) throw new CogError(`console-flush: ${error.reason}: ${error.path}`, 'LispFileError');
            throw error;
          }
          return result;
        });
        s.waiting = false;
        const printed = s.printed.join('');
        s.printed = [];
        say(host, s, printed);
        if (value !== UNSPECIFIED) {
          s.interp.defineGlobal(sym('_'), value);
          say(host, s, `${writeString(value)}\n`);
        }
      } catch (thrown) {
        if (thrown instanceof Pending) {
          s.waiting = true;
          return;
        }
        s.files.abortAudioOperation();
        try { s.files.flushConsole(); }
        catch (error) { reportSpan(host, s, 'error', 'error: '); say(host, s, `${failure(error)}\n`); }
        s.waiting = false;
        const printed = s.printed.join('');
        s.printed = [];
        say(host, s, printed);
        if (thrown instanceof Exit) {
          host.syscall(SYSCALL.exit, thrown.status);
          options.onExit?.(thrown.status);
          return;
        }
        if (thrown instanceof Reboot) {
          host.syscall(SYSCALL.reboot);
          return;
        }
        reportSpan(host, s, thrown instanceof Interrupt ? 'warning' : 'error', 'error: ');
        say(host, s, `${failure(thrown)}\n`);
        // As cog-lisp's REPL does at a console, before its break loop opens: the
        // restarts that were on offer where the error was raised. The break loop
        // waits on how the prompt reads a line without returning (TODO.md).
        if (thrown instanceof Uncaught && thrown.restarts.length > 0) {
          reportSpan(host, s, 'restart', `restarts: ${thrown.restarts.join(' ')}\n`);
        }
      } finally {
        s.interp.deadline = null;
        if (!s.waiting) s.settingsReplay = null;
      }
      s.files.finishAudioDatum();
      host.cancelBitmapFiles();
      host.finishClipboard();
      s.buffer = s.buffer.slice(port.pos);
    }
  };

  /** Service queued mounts before arming a new editor, including after a line
   * completes in this tick. Never steal accepted/partial input or a pending datum.
   * @param {import('../os/host.js').Host} host @param {PromptState} s
   */
  const serviceHomeInit = (host, s) => {
    if (!homeInitPending || s.waiting || s.buffer.trim() !== '' || !host.suspendEmptyPrompt()) return;
    homeInitPending = false;
    syncHomeSource(s);
    s.prompted = false;
    s.buffer = '(if (file-exists? "/home/init.lisp") (begin (load "/home/init.lisp") (if #f #f)))';
    process(host, s);
  };

  return {
    name: COG_KERNEL.name,
    requestHomeInit(source) {
      if (source !== undefined) homeSource = source;
      homeInitPending = true;
    },
    boot(host) {
      const files = new HostFiles({
        host, lineAt: LINE_AT, lineCapacity: LINE_CAPACITY,
        beforeControl: (replayed) => {
          if (replayed) {
            s.printed = []; // this prefix was flushed before the original control
            return;
          }
          syncEnvironment(host, s);
          if (s.printed.length > 0) {
            print(host, s.printed.join(''));
            s.printed = [];
          }
        },
      });
      /** @type {PromptState} */
      const s = {
        interp: /** @type {any} */ (null),
        files,
        buffer: '',
        waiting: false,
        printed: [],
        headless: false,
        prompted: false,
        symbols: [],
        envWidth: 0,
        settingsReplay: null,
        promptPlan: /** @type {any} */ (null),
        promptSettings: /** @type {any} */ (null),
        promptHomeSource: /** @type {any} */ (null),
        promptBackgroundLight: /** @type {any} */ (null),
        promptBackdrop: null,
        presentationWire: /** @type {any} */ (null),
        presentationMetadata: undefined,
      };
      // `lib/` is the language's own, served with the page; every other path
      // is the machine's.
      const isLib = (/** @type {string} */ path) => path === libRoot || path.startsWith(`${libRoot}/`);
      s.interp = createCog({
        readFile: (path) => (isLib(path) && options.readLib ? options.readLib(path) : files.readFile(path)),
        writeFile: (path, text) => files.writeFile(path, text),
        fileExists: (path) => {
          // Boot's final home load consumes a mount queued while system setup
          // was still running. A later mount remains a separate request.
          if (booting && path === '/home/init.lisp') {
            homeInitPending = false;
            syncHomeSource(s);
          }
          return files.exists(path);
        },
        deleteFile: (path) => files.remove(path),
        write: (text) => s.printed.push(text),
        onHashTableChange: (table) => {
          if (s.interp !== null && s.interp.globals.get(sym('*env*'))?.value === table) syncEnvironment(host, s);
        },
        readLine: () => files.consoleLine(),
        commandLine: [COG_KERNEL.name],
        libRoot,
        extend: (interp) => installSystem(interp, files),
      });
      const trusted = (/** @type {string} */ name) => {
        const value = s.interp.globals.get(sym(name))?.value;
        if (!(value instanceof Procedure)) throw new Error(`missing built-in prompt procedure: ${name}`);
        return value;
      };
      s.promptPlan = trusted('%prompt-plan');
      s.promptSettings = trusted('%prompt-current-settings');
      s.promptHomeSource = trusted('%prompt-home-source');
      s.promptBackgroundLight = trusted('%prompt-background-light?');
      s.presentationWire = trusted('%presentation-wire');
      const backdrop = s.interp.globals.get(sym('%console-backdrop-color'))?.value;
      s.promptBackdrop = backdrop instanceof Procedure ? backdrop : null;
      setHomeSource = trusted('%set-prompt-home-source!');
      syncHomeSource(s);
      state = s;
      syncEnvironment(host, s);
      host.syscall(SYSCALL.clear);
      say(host, s, `${header}\n`);
      const init = options.init === undefined ? INIT_PATH : options.init;
      if (init) {
        s.buffer = `(if (file-exists? ${JSON.stringify(init)}) (begin (load ${JSON.stringify(init)}) (if #f #f)))`;
        process(host, s);
        if (s.waiting) return;
      }
      booting = false;
      prompt(host, s);
    },
    tick(host) {
      const s = state;
      if (s === null || host.halted) return 0;
      if (s.waiting) {
        process(host, s);
        if (s.waiting || host.halted) return 0;
        booting = false;
        serviceHomeInit(host, s);
        if (s.waiting || host.halted) return 0;
        prompt(host, s);
      }
      serviceHomeInit(host, s);
      if (s.waiting || host.halted) return 0;
      let lines = 0;
      // A line that is handled is followed at once by another poll, which arms
      // the editor for the next line: keys typed before the next tick are kept.
      while (!s.headless && !s.waiting && !host.halted) {
        serviceHomeInit(host, s);
        if (s.waiting || host.halted) break;
        if (!s.prompted) prompt(host, s);
        const count = host.readPromptLine(LINE_AT, LINE_CAPACITY, CARET_ORIGIN, s.symbols, s.presentationMetadata, true);
        if (count === READ_LINE.waiting) break;
        if (count === READ_LINE.unavailable) {
          s.headless = true;
          break;
        }
        lines += 1;
        s.prompted = false;
        if (count > 0) {
          const line = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(host.memory.readBytes(LINE_AT, count));
          s.buffer += `${line}\n`;
        } else if (s.buffer !== '') {
          s.buffer += '\n';
        }
        process(host, s);
      }
      return lines;
    },
    interrupt(host) {
      if (state === null || !state.waiting) return false;
      if (host.cancelListings()) { state.files.interruptListing(); return true; }
      if (host.cancelFrameWait()) { state.files.interruptFrame(); return true; }
      if (host.cancelConsoleEventRead()) { state.files.interruptEvent(); return true; }
      if (host.cancelBitmapFiles()) { state.files.interruptBitmap(); return true; }
      if (host.cancelClipboard()) { state.files.interruptClipboard(); return true; }
      return false;
    },
  };
}

/**
 * The words for what stopped a datum.
 *
 * @param {unknown} thrown what was thrown
 * @returns {string} the report, without its `error: `
 */
function failure(thrown) {
  if (thrown instanceof Uncaught) return describe(thrown.payload);
  if (thrown instanceof CogError) return thrown.message;
  if (thrown instanceof FileFailure) return thrown.message;
  if (thrown instanceof Interrupt) return thrown.reason;
  if (thrown instanceof RangeError) return 'stack overflow';
  if (thrown instanceof Error) return thrown.message;
  return String(thrown);
}
