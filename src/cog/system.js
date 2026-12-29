/**
 * The machine's files, as the cog-lisp evaluator's host hooks: whole-file reads
 * and writes, existence, removal and listing, made through the ABI's numbered
 * file calls over one machine's syscall surface.
 *
 * The evaluator is synchronous and a mount may answer late (`-1`, pending), so
 * a call that has not answered stops the whole line with {@link Pending}. The
 * kernel runs the line again on a later tick, and this log answers every call
 * the line already made with what it answered then, so an `open` is not made
 * twice and a `read` hands back the same bytes. Only the call that was out is
 * asked again, and the host joins it to the request already in flight
 * ([docs/os.md](../../docs/os.md)).
 *
 * A file's bytes are cells, one character per byte, as the console reads and
 * writes them, so what a program writes to a file reads back the same and
 * prints the same.
 */

import { expandHome, normalize } from '../fs/path.js';
import { ERRNO, OPEN, STATUS } from '../fs/status.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';
import { CONSOLE_CONTROL, isConsoleQuery } from '../fs/control.js';
import { CogError, Interrupt, Pending, Transfer } from './errors.js';
import { CONSOLE_EVENT_BYTES, consoleKeyIndex, consoleKeyName } from '../input/console.js';
import { EOF, HashTable, InputPort, OutputPort, TerminalPort, MString, Procedure, Record as LispRecord, Sym, UNSPECIFIED, char, list, sym } from './values.js';
import { isNumber, toFloat } from './numbers.js';
import { AUDIO_CONTROL, parseAudioEnvelope } from '../fs/audio-protocol.js';
import { EXTRACTION_SAFE_QUERY } from '../fs/extraction.js';
import { clipboardBytes, clipboardFailure, CLIPBOARD_CONTROL as CLIP, CLIPBOARD_STATUS as CS } from '../fs/clipboard.js';

/** Where paths and byte runs are staged in the machine's memory. */
export const ARENA_BASE = 0x2000;

/** A console read this form has asked for and not been answered yet. */
const WAITING = Symbol('waiting');

/** How many bytes the arena has: 256 for a path, the rest for a run of bytes. */
export const ARENA_SIZE = 4096;

/** The most file calls one line may make and still be replayed. */
const LINE_CALLS = 256;

/** The most bytes of `read` and `scan` answers one line may keep to replay. */
const LINE_BYTES = 1 << 20;

/** The most bytes a path may take, its NUL included. */
const PATH_ROOM = 256;

/**
 * One file call the line already made, and what it answered.
 *
 * @typedef {object} LoggedCall
 * @property {number} number the syscall
 * @property {number[]} args its four arguments, which a replay must repeat
 * @property {number} answer what it answered
 * @property {Uint8Array | null} bytes what a `read` or `scan` delivered
 * @property {Uint8Array | readonly bigint[] | null} input immutable request identity; raw PCM octets are private VM-value roots, not retained native PCM buffers
 * @property {{clip:LispRecord,offset:number,length:number}|null} pcm immutable clip-derived write receipt
 */

/**
 * The words for a failed file call, as a program reads them in a condition:
 * `open-input-file: file not found: /tmp/x`, the way cog-lisp words its own.
 *
 * @type {Readonly<Record<number, string>>}
 */
export const REASONS = Object.freeze({
  [STATUS.pending]: 'no answer yet',
  [STATUS.notFound]: 'file not found',
  [STATUS.notDirectory]: 'not a directory',
  [STATUS.isDirectory]: 'is a directory',
  [STATUS.noSpace]: 'no space left',
  [STATUS.badHandle]: 'bad handle',
  [STATUS.invalid]: 'invalid path or name',
  [STATUS.busy]: 'busy',
  [STATUS.readOnly]: 'read-only filesystem',
});

/** A file call that failed: the path, and the status the host answered. */
export class FileFailure extends Error {
  /**
   * @param {string} path the path the call was about
   * @param {number} status the negative status
   */
  constructor(path, status) {
    const reason = REASONS[status] ?? ERRNO[status] ?? `status ${String(status)}`;
    super(`${reason}: ${path}`);
    this.path = path;
    this.status = status;
    /** the words, without the path: what a primitive puts between its name and the path */
    this.reason = reason;
  }
}

/** One machine's files, for one evaluator. */
export class HostFiles {
  /** @type {import('../os/host.js').Host} */
  #host;

  #pathAt;

  #dataAt;

  #capacity;

  /** The directory a relative path resolves against. */
  #cwd = '/';

  /** The directory the line started in, which a retry starts in again. */
  #lineCwd = '/';

  /** @type {LoggedCall[]} */
  #log = [];

  #cursor = 0;

  #logged = 0;

  /**
   * Whether this line has made more calls than can be replayed. From then on a
   * pending call is waited out by asking again at once rather than stopping a
   * line that could not be run again.
   */
  #stuck = false;
  #audioLocked = false;
  #clipboardLocked = false;
  #clipboardInterrupted = false;
  #audioRemaining = 0;
  #audioFd = -1;
  #audioQueryFd = -1;
  /** @type {Set<number>} uploads touched by this datum, not earlier owners */
  #audioUploads = new Set();
  /** One transient committed cache; never part of a session/image. @type {LispRecord|null} */
  #audioCacheClip = null;
  #audioCacheGeneration = 0;
  /** First immutable clip roots and exact operation plans, bounded by the datum log.
   * @type {{clip:LispRecord,gain:number,generation:number,published:boolean,voice:LispRecord|null,reservation:{calls:number,accepted:boolean}|null}[]} */
  #audioPlans = [];
  #audioPlanCursor = 0;
  #audioOperation = false;
  #audioExtraCalls = 0;
  /** Failed private acquisition is a frozen query snapshot too.
     * @type {{request:number,writer:boolean,input:Uint8Array,failure:number|null,error:string|null,flushed:boolean,noOwner:boolean,token?:LispRecord}[]} */
  #audioControls = [];
  #audioControlCursor = 0;
  #audioDiverged = false;
  #audioTransfer = false;
  #audioTransferOffset = 0;

  /** Where `read_line` stages a typed line, and how long a line it takes. */
  #lineAt;

  #lineCapacity;
  /** @type {(replayed: boolean) => void} */
  #beforeControl;
  #consoleFd = -1;
  #targetFd = -1;
  #eventInterrupted = false;
  #frameInterrupted = false;
  #bitmapInterrupted = false;
  #quotaThrough = -1;
  #quotaFailed = false;
  /** @type {number | null} */
  #quotaUpload = null;

  // Only abandon an upload opened by this datum. Already published planes
  // and prior owners remain untouched.
  #cancelQuota() {
    const store = this.#host._graphics.bitmaps;
    if (this.#quotaUpload !== null && store.upload?.id === this.#quotaUpload)
      store.finish(this.#quotaUpload, false);
    this.#quotaUpload = null;
    this.#host.cancelBitmapFiles();
  }
  /** @param {string} reason */
  #refuseQuota(reason) {
    this.#quotaFailed = true;
    this.#cancelQuota();
    throw new CogError(`bitmap: reference replay ${reason}`);
  }
  /** @type {boolean[]} whether each datum barrier had acquired its private fd */
  #flushes = [];
  #flushCursor = 0;
  /** @type {Map<object, () => void>} logical port state to restore on datum replay */
  #portUndo = new Map();

  /** @type {(string | null | typeof WAITING)[]} the lines this form read, in order */
  #lines = [];

  #lineCursor = 0;

  /**
   * @param {object} options where the files are
   * @param {import('../os/host.js').Host} options.host the machine's syscall surface
   * @param {number} [options.base] where the arena starts
   * @param {number} [options.size] how many bytes it has
   * @param {number} [options.lineAt] where `read_line` stages a typed line
   * @param {number} [options.lineCapacity] the longest line `read_line` takes
   * @param {(replayed: boolean) => void} [options.beforeControl] flush output, or discard an already-delivered prefix on a retry
   */
  constructor({ host, base = ARENA_BASE, size = ARENA_SIZE, lineAt = 0, lineCapacity = 0, beforeControl = () => {} }) {
    this.#host = host;
    this.#pathAt = base;
    this.#dataAt = base + PATH_ROOM;
    this.#capacity = size - PATH_ROOM;
    this.#lineAt = lineAt;
    this.#lineCapacity = lineCapacity;
    this.#beforeControl = beforeControl;
  }

  /** @returns {string} the current directory, absolute */
  get cwd() {
    return this.#cwd;
  }

  /** Start a new line: the log belongs to one line. */
  beginLine() {
    this.#flushes = [];
    this.#flushCursor = 0;
    this.#eventInterrupted = false;
    this.#frameInterrupted = false;
    this.#bitmapInterrupted = false;
    this.#quotaThrough = -1;
    this.#quotaFailed = false;
    this.#quotaUpload = null;
    this.#portUndo.clear();
    this.#log = [];
    this.#lines = [];
    this.#lineCursor = 0;
    this.#cursor = 0;
    this.#logged = 0;
    this.#stuck = false;
    this.#audioLocked = false;
    this.#clipboardLocked = false;
    this.#clipboardInterrupted = false;
    this.#audioRemaining = 0;
    this.#audioUploads.clear();
    this.#audioPlans = []; this.#audioPlanCursor = 0;
    this.#audioOperation = false; this.#audioExtraCalls = 0;
    this.#audioControls = []; this.#audioControlCursor = 0;
    this.#audioDiverged = false;
    this.#audioTransfer = false; this.#audioTransferOffset = 0;
    this.#lineCwd = this.#cwd;
  }

  /** Run the same line again: keep what it was answered, from the top. */
  retryLine() {
    this.#audioPlanCursor = 0;
    this.#audioControlCursor = 0;
    this.#audioOperation = false;
    this.#flushCursor = 0;
    for (const undo of this.#portUndo.values()) undo();
    this.#cursor = 0;
    this.#lineCursor = 0;
    this.#cwd = this.#lineCwd;
  }

  /** Keep builtin environment delivery in the same bounded datum journal as
   * drawing/I/O. The callback flushes or discards output without recursively
   * asking for another environment synchronization.
   * @param {number} width logical tab width @param {(replayed:boolean)=>void} before */
  syncEnvironment(width, before) {
    const entry=this.#log[this.#cursor];
    const replayed=!this.#stuck&&entry?.number===SYSCALL.console_env&&entry.args[0]===width;
    before(replayed);
    const status=this.#call(SYSCALL.console_env,width);
    if(status!==0)throw new CogError('environment: console synchronization refused');
  }

  /**
   * A line typed at the console, for `read-line` with no port. `read_line` is
   * polled, so a line still being typed stops the form (`Pending`) and the
   * kernel runs it again; the lines this form already read are answered from a
   * log, so one line is read once and a replay gets what the first pass got.
   *
   * @returns {string | null} the line without its break, `''` for one emptied
   *   with Escape, and null when the console gives no more lines
   * @throws {Pending} when no line is complete yet
   */
  consoleLine() {
    this.flushConsole();
    if (this.#consoleFd >= 0 && new DataView(this.consoleControl(CONSOLE_CONTROL.getInputMode, new Uint8Array(4)).buffer).getUint32(0, true) === 1) {
      throw new CogError('read-line: terminal line input requires line mode');
    }
    if (this.#lines.length <= this.#lineCursor) this.#lines.push(WAITING);
    const logged = this.#lines[this.#lineCursor];
    if (logged !== undefined && logged !== WAITING) {
      this.#lineCursor += 1;
      return logged;
    }
    const count = this.#host.syscall(SYSCALL.read_line, this.#lineAt, this.#lineCapacity, CARET_ORIGIN);
    if (count === READ_LINE.waiting) throw new Pending();
    let line = null;
    if (count > 0) {
      line = '';
      for (const byte of this.#host.memory.readBytes(this.#lineAt, count)) line += String.fromCharCode(byte);
    } else if (count === READ_LINE.empty) {
      line = '';
    }
    this.#lines[this.#lineCursor] = line;
    this.#lineCursor += 1;
    return line;
  }

  /**
   * A path made absolute against the current directory.
   *
   * @param {string} path what the program wrote
   * @returns {string} the absolute path
   * @throws {FileFailure} when it is not a path
   */
  resolve(path) {
    try {
      return normalize(expandHome(path), this.#cwd);
    } catch {
      throw new FileFailure(path, STATUS.invalid);
    }
  }

  /**
   * Make one file call, replaying what this line was already answered.
   *
   * @param {number} number the syscall
   * @param {number} [first] its first argument
   * @param {number} [second] its second argument
   * @param {number} [third] its third argument
   * @param {number} [fourth] its fourth argument
   * @returns {number} the answer
   * @throws {Pending} when the call has not answered and the line can be run again
   */
  #call(number, first = 0, second = 0, third = 0, fourth = 0) {
    const args = [first, second, third, fourth];
    const audio = this.#host.fdDeviceIdentity(first) === 'audio' &&
      (/** @type {number[]} */ ([SYSCALL.control, SYSCALL.write_file, SYSCALL.close, SYSCALL.read, SYSCALL.seek])).includes(number);
    const pcm = audio && number === SYSCALL.write_file && first === this.#audioFd && this.#audioTransfer
      ? this.audioPCMIdentity(this.#host.memory.readBytes(second,third)) : null;
    const quota = number === SYSCALL.graphics && (first === 15 || first === 16);
    const input = quota ? this.#host.memory.readBytes(second, third).slice() :
      number === SYSCALL.control ? this.#host.memory.readBytes(third, fourth).slice() :
      number === SYSCALL.write_file ? pcm !== null ? null :
        audio ? Object.freeze(Array.from(this.#host.memory.readBytes(second,third),BigInt)) :
          this.#host.memory.readBytes(second, third).slice() :
      number === SYSCALL.open ? (() => {
        const path = this.#host.memory.readBytes(first, PATH_ROOM);
        const end = path.indexOf(0);
        return path.slice(0,end < 0 ? path.length : end + 1);
       })() : number === SYSCALL.graphics && first === 12 &&
       third >= 12 && [207, 208].includes(new DataView(this.#host.memory.readBytes(second, third).slice().buffer).getUint32(4, true))
       ? this.#host.memory.readBytes(second, third).slice() : null;
    const old = this.#log[this.#cursor];
    // Do not truncate a replay prefix leading to an allocation, even if
    // divergence occurs on a different syscall before that allocation.
    if (this.#quotaFailed && quota) this.#refuseQuota('already refused');
    if (old && (quota || this.#cursor <= this.#quotaThrough) &&
        (old.number !== number || !old.args.every((v,i) => v === args[i]) ||
        (old.input !== null && (input === null || old.input.length !== input.length ||
          old.input.some((v,i) => Number(v) !== Number(input[i]))))))
      this.#refuseQuota('diverged');
    if (quota && (this.#stuck || (!old && (this.#log.length >= LINE_CALLS || this.#logged + 2 * third > LINE_BYTES))))
      this.#refuseQuota('capacity exhausted');
    if (this.#clipboardLocked) {
      if (old && (old.number!==number || !old.args.every((v,i)=>v===args[i]) ||
          (old.input!==null && (input===null || old.input.length!==input.length || old.input.some((v,i)=>Number(v)!==Number(input[i]))))))
        throw new CogError('clipboard: reference replay diverged','LispError',[sym('invalid')]);
      const room=number===SYSCALL.control ? fourth : number===SYSCALL.read ? third : number===SYSCALL.scan ? fourth : 0;
      if (!old && (this.#stuck || this.#log.length>=LINE_CALLS || this.#logged+room>LINE_BYTES))
        throw new CogError('clipboard: reference replay capacity exhausted','LispError',[sym('busy')]);
    }
    if (old && (this.#audioLocked || this.#audioDiverged) && (old.number !== number || !old.args.every((v,i) => v === args[i]) ||
        (old.input !== null && (input === null || old.input.length !== input.length || old.input.some((v,i) => Number(v) !== Number(input[i])))) ||
        (old.pcm !== null && (pcm === null || old.pcm.clip !== pcm.clip || old.pcm.offset !== pcm.offset || old.pcm.length !== pcm.length))))
      this.audioDivergence('audio: reference replay diverged');
    if (audio && !old && number === SYSCALL.control && second === AUDIO_CONTROL.begin) {
      const meta = input instanceof Uint8Array && parseAudioEnvelope(input);
      if (meta) {
        const plan = this.#audioPlans[this.#audioPlanCursor-1];
        const bounded = first === this.#audioFd && plan?.generation === 0 && Array.isArray(plan.clip.fields[0]) &&
          plan.clip.fields[0].length === meta.count && plan.clip.fields[1] === BigInt(meta.rate) && plan.clip.fields[2] === 1n;
        // A generic fd caller has not proved the encoder's chunk plan. Reserve
        // the worst-case one-sample writes, or refuse BEFORE BEGIN. This is not
        // an unsafe raw escape around the finite public encoder.
        this.reserveAudio(bounded ? Math.ceil(meta.bytes / 3840) + 12 : meta.count + 20);
      }
    }
    if (audio && !old && number === SYSCALL.control &&
        (/** @type {number[]} */ ([AUDIO_CONTROL.start,AUDIO_CONTROL.stop,AUDIO_CONTROL.setGain])).includes(second))
      this.reserveAudio(8);
    if ((audio || this.#audioLocked || this.#audioOperation) && !old) {
      const reply = number === SYSCALL.control ? fourth : number === SYSCALL.read ? third : number === SYSCALL.scan ? fourth : 0;
      if (this.#stuck || this.#log.length + this.#audioExtraCalls >= LINE_CALLS ||
          this.#logged + reply > LINE_BYTES ||
          (!audio && !this.#audioOperation && this.#log.length + this.#audioExtraCalls + this.#audioRemaining >= LINE_CALLS))
        throw new CogError('audio: reference replay capacity exhausted');
    }
    if (audio) {
      this.#audioLocked = true;
      if (number === SYSCALL.control && (/** @type {number[]} */ ([AUDIO_CONTROL.start,AUDIO_CONTROL.abort,AUDIO_CONTROL.stopAll,AUDIO_CONTROL.stop,AUDIO_CONTROL.setGain])).includes(second))
        this.#audioRemaining = 0;
    }
    if ((audio || this.#audioOperation) && this.#audioRemaining > 0) this.#audioRemaining--;
    if (this.#stuck) return this.#host.syscall(number, first, second, third, fourth);

    const entry = this.#log[this.#cursor];
    if (number === SYSCALL.graphics && input !== null && entry && entry.number === number &&
        (entry.input === null || entry.input.length !== input.length || entry.input.some((v, i) => Number(v) !== Number(input[i]))))
      throw new CogError('bitmap file: reference replay request changed');
    if (entry !== undefined) {
      if (entry.number === number && entry.args.every((value, index) => value === args[index])) {
        this.#cursor += 1;
        if (entry.answer !== STATUS.pending) {
          if (entry.bytes !== null) this.#host.memory.writeBytes(this.#target(number, args), entry.bytes);
          if (pcm !== null && entry.answer > 0) this.#audioTransferOffset += entry.answer;
          return entry.answer;
        }
        if (this.#listingInterrupted && number === SYSCALL.open && second === 65537) {
          this.#listingInterrupted = false;
          throw new Interrupt('interrupted');
        }
        const settled = this.#host.syscall(number, first, second, third, fourth);
        if (settled === STATUS.pending) throw new Pending();
        entry.answer = settled;
        entry.bytes = this.#delivered(number, args, settled);
        if (entry.bytes !== null) this.#logged += entry.bytes.length;
        if (pcm !== null && settled > 0) this.#audioTransferOffset += settled;
        return settled;
      }
      // The line did not make the same call this time: what the log holds from
      // here on belongs to another path through the line, so it goes.
      this.#log.length = this.#cursor;
      this.#logged = this.#log.reduce((sum, call) => sum + (call.bytes?.length ?? 0) +
        (call.number === SYSCALL.graphics && (call.args[0] === 15 || call.args[0] === 16) ? call.input?.length ?? 0 : 0), 0);
    }

    if (quota) {
      this.#quotaThrough = this.#cursor;
      this.#logged += third; // input identity; room for the reply checked above
    }
    const answer = this.#host.syscall(number, first, second, third, fourth);
    if (pcm !== null && answer > 0) this.#audioTransferOffset += answer;
    if (audio && number === SYSCALL.control) {
      if (second === AUDIO_CONTROL.begin && answer === 0) this.#audioUploads.add(first);
      if ((second === AUDIO_CONTROL.commit && answer === 16) || (second === AUDIO_CONTROL.abort && answer === 0))
        this.#audioUploads.delete(first);
    }
    if (audio && number === SYSCALL.write_file && answer > 0) this.#audioUploads.add(first);
    const bytes = this.#delivered(number, args, answer);
    if (this.#log.length >= LINE_CALLS || (bytes !== null && this.#logged + bytes.length > LINE_BYTES)) {
      this.#stuck = true;
    }
    this.#log.push({ number, args, answer, bytes, input, pcm });
    this.#cursor += 1;
    if (bytes !== null) this.#logged += bytes.length;
    if (answer === STATUS.pending && !this.#stuck) throw new Pending();
    return answer;
  }

  /** Reserve a measured finite operation before its first delivery barrier.
   * @param {number} calls plan including writes, queries, errors and cleanup */
  reserveAudio(calls) {
    if (!Number.isSafeInteger(calls) || calls < 0 || this.#stuck ||
        this.#cursor + this.#audioExtraCalls + calls > LINE_CALLS || this.#logged + 2048 > LINE_BYTES)
      throw new CogError('audio-play!: audio transport-busy');
    this.#audioRemaining = Math.max(this.#audioRemaining, calls);
  }

  /** The public encoder's initial capacity decision is itself immutable on retry.
   * @param {number} calls complete measured plan */
  reserveAudioPlan(calls) {
    const plan = this.#audioPlans[this.#audioPlanCursor-1];
    if (plan?.reservation) {
      if (plan.reservation.calls !== calls) this.audioDivergence('audio-play!: audio reference replay diverged');
      if (!plan.reservation.accepted) throw new CogError('audio-play!: audio transport-busy');
      this.#audioRemaining = Math.max(this.#audioRemaining,calls);
      return;
    }
    try { this.reserveAudio(calls); }
    catch (error) { if (plan) plan.reservation = {calls,accepted:false}; throw error; }
    if (plan) plan.reservation = {calls,accepted:true};
  }

  /** @param {LispRecord} clip canonical immutable clip @param {number} gain wire-equivalent gain @returns {number} frozen cached generation or zero */
  audioPlan(clip,gain) {
    this.#audioOperation = true;
    this.#audioTransfer = false; this.#audioTransferOffset = 0;
    const at = this.#audioPlanCursor++;
    const old = this.#audioPlans[at];
    if (old) {
      const a = old.clip.fields, b = clip.fields;
      if (old.gain !== gain || a[1] !== b[1] || a[2] !== b[2] || !Array.isArray(a[0]) || !Array.isArray(b[0]) ||
          a[0].length !== b[0].length || a[0].some((v,i) => v !== b[0][i]))
        this.audioDivergence('audio-play!: audio reference replay diverged');
      return old.generation;
    }
    if (at >= LINE_CALLS) throw new CogError('audio-play!: audio transport-busy');
    const generation = this.#audioCacheClip === clip ? this.#audioCacheGeneration : 0;
    this.#audioPlans.push({clip,gain,generation,published:false,voice:null,reservation:null});
    return generation;
  }

  /** Publishing an acknowledged commit is first-execution-only: replay must
   * neither upload again nor rewind a cache changed by a later operation.
   * @param {LispRecord} clip clip @param {number} generation acknowledged generation */
  audioCache(clip,generation) {
    const plan = this.#audioPlans[this.#audioPlanCursor-1];
    if (!plan || plan.published) return;
    plan.published = true;
    this.#audioCacheClip = clip; this.#audioCacheGeneration = generation;
  }

  /** Retain exactly the original returned wrapper until datum completion.
   * @param {LispRecord} voice candidate token @returns {LispRecord} original token */
  audioVoiceReceipt(voice) {
    const plan = this.#audioPlans[this.#audioPlanCursor-1];
    if (!plan) throw new CogError('audio: missing voice acceptance receipt');
    if (plan.voice) {
      if (plan.voice.type !== voice.type || plan.voice.fields.some((v,i)=>v!==voice.fields[i]))
        this.audioDivergence('audio: voice acceptance receipt diverged');
      return plan.voice;
    }
    plan.voice = voice;
    return voice;
  }
  /** @param {LispRecord} token stream token @returns {LispRecord} first accepted token */
  audioStreamReceipt(token) {
    const receipt=this.#audioControls[this.#audioControlCursor-1];
    if(!receipt||receipt.request!==AUDIO_CONTROL.streamOpen)throw new CogError('audio: missing stream receipt');
    if(receipt.token){
      if(receipt.token.type!==token.type||receipt.token.fields.some((v,i)=>v!==token.fields[i]))
        this.audioDivergence('audio: stream token diverged');
      return receipt.token;
    }
    receipt.token=token;return token;
  }

  /** Release bounded datum receipts/roots only after completion or actual abort.
   * A pending suspension deliberately retains them and the one private cache. */
  finishAudioDatum() {
    if (this.#audioDiverged) this.abortAudioOperation();
    if (this.#audioLocked || this.#audioPlans.length !== 0 || this.#audioControls.length !== 0) this.beginLine();
  }

  /** A caught divergence cannot reopen an accepted ordinal in this datum.
   * @param {string} message diagnostic @returns {never} always refuses */
  audioDivergence(message) { this.#audioDiverged = true; throw new CogError(message); }

  /** Actual datum abort only; Pending replay must not call physical cleanup. */
  abortAudioOperation() {
    for (const fd of this.#audioUploads) if (this.#host.fdDeviceIdentity(fd) === 'audio') {
      const bytes = new Uint8Array([1,0,8,0,0,0,0,0]);
      this.#host.memory.writeBytes(this.#dataAt,bytes);
      this.#host.syscall(SYSCALL.control,fd,AUDIO_CONTROL.abort,this.#dataAt,bytes.length);
    }
    this.#audioUploads.clear(); this.#audioRemaining = 0;
    this.#audioOperation = false; this.#audioTransfer = false;
  }

  /** @param {number} request device-local request @param {Uint8Array} bytes packet
   * @param {boolean} [writer] query the actual writer @returns {Uint8Array|number} reply/refusal */
  audioControl(request, bytes, writer = false) {
    if (this.#audioDiverged) {
      if (request === AUDIO_CONTROL.abort) { this.abortAudioOperation(); return new Uint8Array(0); }
      throw new CogError('audio: reference datum replay diverged');
    }
    const at = this.#audioControlCursor++;
    let receipt = this.#audioControls[at];
    if (receipt) {
      if (receipt.request !== request || receipt.writer !== writer || receipt.input.length !== bytes.length || receipt.input.some((v,i)=>v!==bytes[i]))
        this.audioDivergence('audio: reference control ordinal diverged');
    } else {
      if (at >= LINE_CALLS) throw new CogError('audio: reference control capacity exhausted');
      receipt = {request,writer,input:bytes.slice(),failure:null,error:null,flushed:false,
        noOwner:request === AUDIO_CONTROL.stopAll && this.#audioFd < 0}; this.#audioControls.push(receipt);
    }
    try {
    if (receipt.error !== null && !receipt.flushed) throw new CogError(receipt.error);
    if (!receipt.flushed && !this.#audioOperation && !receipt.noOwner) this.reserveAudio(8);
    receipt.flushed = true;
    this.flushConsole();
    if (receipt.error !== null) throw new CogError(receipt.error);
    if (receipt.failure !== null) return receipt.failure;
    if (receipt.noOwner || (request === AUDIO_CONTROL.stopAll && this.#audioFd < 0)) {
      this.#audioOperation = false; this.#audioRemaining = 0; return new Uint8Array(0);
    }
    if (((request >= AUDIO_CONTROL.voiceState && request <= AUDIO_CONTROL.setGain) ||
        (request>=AUDIO_CONTROL.streamState&&request<=AUDIO_CONTROL.streamStart)) && this.#audioFd < 0) {
      receipt.failure = STATUS.badHandle; return receipt.failure;
    }
    const query = !writer && (request === AUDIO_CONTROL.state || request === AUDIO_CONTROL.capabilities || request === AUDIO_CONTROL.masterGain);
    if (query && this.#audioQueryFd < 0) {
      let fd = this.openAudio(OPEN.read);
      // Readiness is independent of writable-owner capacity. Conversely, a
      // full read-only table can use an available private writable owner.
      if (fd === STATUS.noSpace) {
        fd = this.#audioFd >= 0 ? this.#audioFd : request===AUDIO_CONTROL.masterGain ? STATUS.noSpace :
          this.openAudio(OPEN.read|OPEN.write);
        if (fd >= 0) this.#audioFd = fd;
      }
      if (fd === STATUS.pending) throw new Pending();
      if (fd < 0) { receipt.failure = fd; return fd; }
      this.#audioQueryFd = fd;
    }
    if (!query && this.#audioFd < 0) {
      const fd = this.openAudio(OPEN.read | OPEN.write);
      if (fd === STATUS.pending) throw new Pending();
      if (fd < 0) { receipt.failure = fd; return fd; }
      this.#audioFd = fd;
    }
    const old = this.#log[this.#cursor];
    this.#beforeControl(old?.number === SYSCALL.control);
    this.#host.memory.writeBytes(this.#dataAt, bytes);
    const fd = query ? this.#audioQueryFd : this.#audioFd;
    const status = this.#call(SYSCALL.control,fd,request,this.#dataAt,bytes.length);
    if (request === AUDIO_CONTROL.begin && status === 0) {
      const plan = this.#audioPlans[this.#audioPlanCursor-1], meta = parseAudioEnvelope(bytes);
      this.#audioTransfer = !!(plan && plan.generation === 0 && meta && Array.isArray(plan.clip.fields[0]) &&
        meta.count === plan.clip.fields[0].length && meta.rate === Number(plan.clip.fields[1]) && plan.clip.fields[2] === 1n);
      this.#audioTransferOffset = 0;
    }
    if (request === AUDIO_CONTROL.commit || request === AUDIO_CONTROL.abort || request === AUDIO_CONTROL.start) this.#audioTransfer = false;
    if (request === AUDIO_CONTROL.abort || request === AUDIO_CONTROL.stopAll) { this.#audioOperation = false; this.#audioRemaining = 0; }
    return status < 0 ? status : this.#host.memory.readBytes(this.#dataAt,status).slice();
    } catch (error) {
      if (error instanceof CogError && !this.#audioDiverged && receipt.error === null) receipt.error = error.message;
      throw error;
    }
  }

  /** Private acquisition belongs to the original datum's existing call budget,
   * without inserting different syscall-log entries when a retry finds a cache.
   * @param {number} flags access mode @returns {number} fd or refusal */
  openAudio(flags) {
    if (this.#stuck || this.#log.length + this.#audioExtraCalls >= LINE_CALLS) return STATUS.busy;
    this.#audioExtraCalls++;
    if (this.#audioOperation && this.#audioRemaining > 0) this.#audioRemaining--;
    return this.#host.syscall(SYSCALL.open,this.#stagePath('/dev/snd/default'),flags);
  }

  /** @param {Uint8Array} bytes one safe PCM chunk @returns {number} exact accepted length or refusal */
  audioWrite(bytes) {
    if (this.#audioFd < 0 || bytes.length > this.#capacity) return STATUS.invalid;
    const old = this.#log[this.#cursor];
    this.#beforeControl(old?.number === SYSCALL.write_file);
    this.#host.memory.writeBytes(this.#dataAt,bytes);
    return this.#call(SYSCALL.write_file,this.#audioFd,this.#dataAt,bytes.length);
  }

  /** Validate every clip-derived payload (including low-level writes on that
   * fd), keeping the first immutable VM clip rather than native PCM copies.
   * @param {Uint8Array} bytes staged request @returns {{clip:LispRecord,offset:number,length:number}} receipt identity */
  audioPCMIdentity(bytes) {
    const plan = this.#audioPlans[this.#audioPlanCursor-1];
    const samples = plan?.clip.fields[0], offset = this.#audioTransferOffset;
    if (!plan || !Array.isArray(samples) || bytes.length !== Math.min(3840,samples.length*2-offset))
      this.audioDivergence('audio: invalid bounded PCM chunk plan');
    for (let i=0;i<bytes.length;i++) {
      const index = offset+i, sample = samples[index>>>1];
      if (typeof sample !== 'bigint' || sample < -32768n || sample > 32767n) this.audioDivergence('audio: invalid PCM plan');
      const encoded = Number(BigInt.asUintN(16,sample));
      if (bytes[i] !== (index%2 === 0 ? encoded&255 : encoded>>>8)) this.audioDivergence('audio: PCM payload diverged');
    }
    return Object.freeze({clip:plan.clip,offset,length:bytes.length});
  }

  /**
   * Where a call that delivers bytes puts them: `read`'s second argument,
   * `scan`'s third.
   *
   * @param {number} number the syscall
   * @param {number[]} args its arguments
   * @returns {number} the address
   */
  #target(number, args) {
    if (number === SYSCALL.real_time || number === SYSCALL.display_size) return /** @type {number} */ (args[0]);
    if (number === SYSCALL.graphics) return /** @type {number} */ (args[1]);
    return /** @type {number} */ (number === SYSCALL.scan || number === SYSCALL.control ? args[2] : args[1]);
  }

  /**
   * A copy of what a `read` or `scan` delivered, to replay.
   *
   * @param {number} number the syscall
   * @param {number[]} args its arguments
   * @param {number} answer what it answered
   * @returns {Uint8Array | null} the bytes, or null for any other call
   */
  #delivered(number, args, answer) {
    if ((number !== SYSCALL.read && number !== SYSCALL.scan && number !== SYSCALL.control &&
          number !== SYSCALL.real_time && number !== SYSCALL.display_size && number !== SYSCALL.graphics) || answer <= 0) return null;
    return this.#host.memory.readBytes(this.#target(number, args), answer).slice();
  }

  /**
   * Stage a path where `open` wants it, NUL-terminated.
   *
   * @param {string} path the absolute path
   * @returns {number} its address
   * @throws {FileFailure} when it does not fit
   */
  #stagePath(path) {
    const bytes = new TextEncoder().encode(path);
    if (bytes.length + 1 > PATH_ROOM) throw new FileFailure(path, STATUS.invalid);
    this.#host.memory.writeBytes(this.#pathAt, bytes);
    this.#host.memory.writeU8(this.#pathAt + bytes.length, 0);
    return this.#pathAt;
  }

  /**
   * Text read back from the arena, a character per byte.
   *
   * @param {number} length how many bytes
   * @returns {string} the text
   */
  #text(length) {
    let text = '';
    for (const byte of this.#host.memory.readBytes(this.#dataAt, length)) text += String.fromCharCode(byte);
    return text;
  }

  /**
   * Open a path, or fail with its status.
   *
   * @param {string} path the absolute path
   * @param {number} flags `OPEN`'s bits
   * @returns {number} the handle
   * @throws {FileFailure} when it will not open
   */
  #open(path, flags) {
    const fd = this.#call(SYSCALL.open, this.#stagePath(path), flags);
    if (fd < 0) throw new FileFailure(path, fd);
    return fd;
  }

  /** @param {string} path @param {number} mode */
  metadata(path, mode) {
    this.flushConsole();
    const full = this.resolve(path);
    const fd = this.#open(full, mode);
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    let text = '';
    for (;;) {
      const count = this.#call(SYSCALL.read, fd, this.#dataAt, this.#capacity);
      if (count <= 0) {
        this.#call(SYSCALL.close, fd);
        if (count < 0) throw new FileFailure(full, count);
        return text + decoder.decode();
      }
      text += decoder.decode(this.#host.memory.readBytes(this.#dataAt, count), { stream: true });
    }
  }

  /**
   * A whole file's text.
   *
   * @param {string} path the file, absolute or relative to the current directory
   * @returns {string} its text
   * @throws {FileFailure} when it cannot be read
   */
  readFile(path) {
    this.flushConsole();
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    let text = '';
    for (;;) {
      const count = this.#call(SYSCALL.read, fd, this.#dataAt, this.#capacity);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
      if (count === 0) break;
      text += this.#text(count);
    }
    this.#call(SYSCALL.close, fd);
    return text;
  }

  /**
   * Replace a file's text, making the file when it is not there.
   *
   * @param {string} path the file
   * @param {string} text its new text; a character past 0xFF is written as `?`
   * @returns {void}
   * @throws {FileFailure} when it cannot be written
   */
  writeFile(path, text) {
    this.flushConsole();
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.write | OPEN.create | OPEN.truncate);
    for (let at = 0; at < text.length; at += this.#capacity) {
      const chunk = text.slice(at, at + this.#capacity);
      for (let i = 0; i < chunk.length; i += 1) {
        const code = chunk.charCodeAt(i);
        this.#host.memory.writeU8(this.#dataAt + i, code > 0xff ? 0x3f : code);
      }
      const count = this.#call(SYSCALL.write_file, fd, this.#dataAt, chunk.length);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
    }
    const status = this.#call(SYSCALL.close, fd);
    if (status < 0) throw new FileFailure(full, status);
  }

  /** Clear the console through a private terminal handle, not a data write. */
  clearConsole() {
    this.consoleControl(CONSOLE_CONTROL.clear, new Uint8Array(0));
  }
  #listingInterrupted = false;
  interruptListing() { this.#listingInterrupted = true; }
  interruptClipboard() { this.#clipboardInterrupted=true; }
  /** Entire finite operation reserves before effects; ordinary reply journal,
   * no clipboard cache, private fd or authority escapes into Lisp.
   * @param {number} operation @param {string} text */
  clipboardExchange(operation,text) {
    if (this.#clipboardInterrupted) { this.#clipboardInterrupted=false; throw new Interrupt('interrupted'); }
    const bytes=clipboardBytes(text);
    if (this.#stuck || this.#cursor+32>LINE_CALLS || this.#logged+66000>LINE_BYTES)
      throw new CogError('clipboard: reference replay capacity exhausted','LispError',[sym('busy')]);
    this.#clipboardLocked=true;
    this.flushConsole();
    const fd=this.#call(SYSCALL.open,this.#stagePath('/dev/clipboard/text'),OPEN.read|OPEN.write);
    if (fd<0) return fd===STATUS.noSpace ? CS.busy : CS.unavailable;
    /** @param {number} op @param {Uint8Array} [body] @param {number} [length] @param {boolean} [pull] */
    const exchange=(op,body=new Uint8Array(),length=body.length,pull=false) => {
      if (this.#clipboardInterrupted) { this.#clipboardInterrupted=false; throw new Interrupt('interrupted'); }
      const packet=new Uint8Array(pull ? 3072 : 8+body.length), view=new DataView(packet.buffer);
      view.setUint32(0,1,true); view.setUint32(4,length,true); packet.set(body,8);
      this.#host.memory.writeBytes(this.#dataAt,packet);
      const n=this.#call(SYSCALL.control,fd,op,this.#dataAt,packet.length);
      if (n<8) {
        const refused=new Uint8Array(8);
        new DataView(refused.buffer).setUint32(0,
          n===STATUS.busy || n===STATUS.noSpace ? CS.busy :
          n===STATUS.badHandle ? CS.cancelled : n===STATUS.invalid || n>=0 ? CS.invalid :
          n===STATUS.notFound ? CS.unavailable : CS.refused,true);
        return refused;
      }
      return this.#host.memory.readBytes(this.#dataAt,n).slice();
    };
    /** @param {Uint8Array} packet */
    const status=packet=>new DataView(packet.buffer).getUint32(0,true);
    let result;
    try {
      if (operation===0) {
        const p=exchange(CLIP.available); result=status(p) || (new DataView(p.buffer).getUint32(4,true)!==0);
      } else if (operation===3) {
        let p=exchange(CLIP.begin,new Uint8Array(),bytes.length);
        if (status(p)) result=status(p);
        else {
          for (let at=0;at<bytes.length;at+=3064) {
            p=exchange(CLIP.chunk,bytes.subarray(at,at+3064)); if (status(p)) break;
          }
          if (!status(p)) p=exchange(CLIP.commit);
          result=status(p) || true;
        }
      } else {
        const p=exchange(CLIP.snapshot), n=new DataView(p.buffer).getUint32(4,true);
        if (status(p)) result=status(p);
        else if (operation===1) result=n!==0;
        else {
          const out=new Uint8Array(n);
          for (let at=0;at<n;) {
            const part=exchange(CLIP.pull,new Uint8Array(),0,true);
            if (status(part) || part.length<=8 || at+part.length-8>n) throw new CogError('clipboard: invalid snapshot');
            out.set(part.subarray(8),at); at+=part.length-8;
          }
          result=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(out);
        }
      }
    } catch (error) {
      if (error instanceof Pending) throw error;
      this.#call(SYSCALL.close,fd); throw error;
    }
    this.#call(SYSCALL.close,fd);
    return result;
  }

  /**
   * @param {number} request operation
   * @param {Uint8Array} buffer payload and reply space
   * @returns {Uint8Array} a query reply, or an empty mutation result
   */
  consoleControl(request, buffer) {
    if ((request === CONSOLE_CONTROL.readEvent || request === CONSOLE_CONTROL.readInputEvent) && this.#eventInterrupted) {
      this.#eventInterrupted = false;
      this.#beforeControl(true);
      throw new Interrupt('interrupted');
    }
    if (request !== CONSOLE_CONTROL.flush && request !== CONSOLE_CONTROL.keyDown &&
         (this.#targetFd >= 0 || isConsoleQuery(request) || request === CONSOLE_CONTROL.reserveTop ||
          request === CONSOLE_CONTROL.saveScreen ||
          request === CONSOLE_CONTROL.setInputSubscription)) this.flushConsole();
    if (this.#targetFd < 0 && request < CONSOLE_CONTROL.batch && !isConsoleQuery(request)) {
      const packet = new Uint8Array(4 + buffer.length);
      new DataView(packet.buffer).setUint32(0, request, true);
      packet.set(buffer, 4);
      request = CONSOLE_CONTROL.defer;
      buffer = packet;
    }
    if (buffer.length > this.#capacity) throw new FileFailure('/dev/console', STATUS.invalid);
    if (this.#targetFd < 0 && this.#consoleFd < 0) {
      // Private acquisition is outside the datum replay log; the cached handle
      // must not change the sequence of logged operations on a pending retry.
      const fd = this.#host.syscall(SYSCALL.open, this.#stagePath('/dev/console'), OPEN.read | OPEN.write);
      if (fd === STATUS.pending) throw new Pending();
      if (fd < 0) throw new FileFailure('/dev/console', fd);
      this.#consoleFd = fd;
    }
    const fd = this.#targetFd < 0 ? this.#consoleFd : this.#targetFd;
    const entry = this.#log[this.#cursor];
    const address = buffer.length === 0 ? 0 : this.#dataAt;
    const replayed = !this.#stuck && entry?.number === SYSCALL.control &&
      entry.args[0] === fd && entry.args[1] === request &&
      entry.args[2] === address && entry.args[3] === buffer.length;
    this.#beforeControl(replayed);
    this.#host.memory.writeBytes(address, buffer);
    const status = this.#call(SYSCALL.control, fd, request, address, buffer.length);
    if (status < 0) throw new FileFailure('/dev/console', status);
    if (request === CONSOLE_CONTROL.readInputEvent ? status !== 0 && (status < 32 || status > buffer.length) :
        status !== (isConsoleQuery(request) || request === CONSOLE_CONTROL.reserveTop ||
          request === CONSOLE_CONTROL.saveScreen ? buffer.length : 0) &&
         !(request === CONSOLE_CONTROL.readEvent && status === 0)) throw new FileFailure('/dev/console', STATUS.invalid);
    return this.#host.memory.readBytes(address, status).slice();
  }
  interruptEvent() { this.#eventInterrupted = true; }
  interruptFrame() { this.#frameInterrupted = true; }

  /** Flush drawing, then suspend until one frame after this request. */
  waitFrame() {
    if (this.#frameInterrupted) {
      this.#frameInterrupted = false;
      this.#beforeControl(true);
      throw new Interrupt('interrupted');
    }
    if (this.#stuck) throw new CogError('wait-frame: reference datum replay budget exhausted');
    this.flushConsole();
    const status = this.#call(SYSCALL.wait_frame);
    if (status === STATUS.pending) {
      if (this.#stuck) { this.#host.cancelFrameWait(); throw new CogError('wait-frame: reference datum replay budget exhausted'); }
      throw new Pending();
    }
    if (status !== 0) throw new CogError(`wait-frame: refused (${status})`);
  }

  /** @returns {bigint} exact elapsed milliseconds; journaled across a pending datum */
  realTime() {
    const status = this.#call(SYSCALL.real_time, this.#dataAt, 8);
    if (status !== 8) throw new CogError(`get-internal-real-time: refused (${status})`);
    const bytes = this.#host.memory.readBytes(this.#dataAt, 8);
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
  }

  /** @returns {import('./values.js').Value} committed CSS-pixel surface, not a grid estimate */
  displaySize() {
    this.flushConsole();
    const status = this.#call(SYSCALL.display_size, this.#dataAt, 8);
    if (status !== 8) throw new CogError('display-size: page geometry is unavailable');
    const bytes = this.#host.memory.readBytes(this.#dataAt, 8);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return list([BigInt(view.getUint32(0, true)), BigInt(view.getUint32(4, true))]);
  }

  /** @param {number} request operation @param {number} target slot/ID @param {import('./values.js').Value} value scalar or RGBA @returns {import('./values.js').Value} result */
  graphicsCall(request, target, value) {
    const mutation = request === 4 || request === 6;
    if (!mutation) this.flushConsole();
    let packet = new Uint8Array(16);
    let view = new DataView(packet.buffer);
    view.setUint32(0, target, true);
    if (request === 2) view.setUint32(4, Number(value), true);
    if (request === 4) view.setFloat64(8, toFloat(/** @type {import('./numbers.js').Num} */ (value)), true);
    if (request === 6) {
      if (!Array.isArray(value) || value.length !== 4 || value.some((v) => typeof v !== 'bigint' || v < 0n || v > 255n)) throw new CogError('graphics: invalid RGBA');
      packet.set(value.map(Number), 8);
    }
    if (mutation) {
      const deferred = new Uint8Array(20);
      new DataView(deferred.buffer).setUint32(0, request, true);
      deferred.set(packet, 4);
      packet = deferred;
    }
    const op = mutation ? 8 : request;
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.graphics && entry.args[0] === op);
    this.#host.memory.writeBytes(this.#dataAt, packet);
    const status = this.#call(SYSCALL.graphics, op, this.#dataAt, packet.length);
    if (status < 0) throw new CogError('graphics: protected, stale or invalid display request');
    if (mutation || request === 2) return UNSPECIFIED;
    packet = this.#host.memory.readBytes(this.#dataAt, 16).slice();
    view = new DataView(packet.buffer);
    if (request === 5 || request === 7) {
      if (status !== 16 || (request === 7 && packet[11] !== 255)) throw new CogError('graphics: invalid color reply');
      return [...packet.subarray(8, 12)].map(BigInt);
    }
    return request === 3 ? view.getFloat64(8, true) : BigInt(view.getUint32(4, true));
  }

  /** @param {number} target borrowed ID @param {number} operation text/pixel operation
   * @param {import('./values.js').Value} value byte vector @returns {import('./values.js').Value} byte reply */
  graphicsTextCall(target, operation, value, preference = 64) {
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'bigint' || v < 0n || v > 255n) ||
        value.length > ([210,421,429,432].includes(operation) ? 2992 : 1100)) throw new CogError('graphics: invalid text packet');
    if ([207,208].includes(operation)) throw new CogError('graphics: PNG files require the bitmap file bridge');
    const resource = (operation >= 200 && operation <= 205) || (operation >= 209 && operation <= 212) || (operation >= 300 && operation <= 317) ||
      (operation >= 400 && operation <= 432) || (operation >= 500 && operation <= 507);
    // rgba->image (I5): an upload the replay journal cannot hold is refused
    // before anything is staged, as a tile map's is.
    if (operation === 209 && this.#cursor >= this.#log.length) {
      const bytes = Uint8Array.from(value.map(Number)), v = new DataView(bytes.buffer);
      if (bytes.length !== 12) throw new CogError('rgba->image: invalid staging packet');
      const size = v.getUint32(0,true)*v.getUint32(4,true)*4;
      // A chunk journals about three calls (measured: 22 chunks, 69 calls).
      if (this.#stuck || this.#log.length + 3*Math.ceil(size/2984)+8 > LINE_CALLS ||
          this.#logged + size + 4096 > LINE_BYTES) { this.#cancelQuota(); throw new CogError('rgba->image: reference replay capacity exhausted'); }
    }
    if (operation === 420 && this.#cursor >= this.#log.length) {
      const bytes = Uint8Array.from(value.map(Number)), v = new DataView(bytes.buffer);
      if (bytes.length !== 12) throw new CogError('tile map: invalid staging packet');
      const count = v.getUint32(0,true)*v.getUint32(4,true);
      if (this.#stuck || this.#log.length + 4*Math.ceil(count/700)+20 > LINE_CALLS ||
          this.#logged + count*4+4096 > LINE_BYTES) throw new CogError('tile map: reference replay capacity exhausted');
    }
    if (resource && (this.#stuck || (this.#cursor >= this.#log.length &&
        (this.#log.length + 4 > LINE_CALLS || this.#logged + value.length + 8 > LINE_BYTES))))
      this.#refuseQuota('capacity exhausted');
    const mutation = [0, 5, 7, 15, 16, 17, 19, 100, 103, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 206, 302,303,304,305,306,307,308,309,315,408,409,411,413,415,416,431].includes(operation);
    if (!mutation) this.flushConsole();
    const allocation = [200,203,204,209,429].includes(operation);
    const offset = allocation ? 4 : 0;
    const packet = new Uint8Array(offset + 8 + value.length);
    if (packet.length > 3000) throw new CogError('graphics: invalid allocation packet');
    const view = new DataView(packet.buffer);
    if (allocation) view.setUint32(0, preference, true);
    view.setUint32(offset, target, true);
    view.setUint32(offset + 4, operation, true);
    packet.set(value.map(Number), offset + 8);
    const op = allocation ? 15 : mutation ? 13 : 12;
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.graphics && entry.args[0] === op);
    this.#host.memory.writeBytes(this.#dataAt, packet);
    if (resource && (this.#stuck || (this.#cursor >= this.#log.length &&
        (this.#log.length + 1 > LINE_CALLS || this.#logged + packet.length > LINE_BYTES))))
      this.#refuseQuota('capacity exhausted');
    const status = this.#call(SYSCALL.graphics, op, this.#dataAt, packet.length);
    if (status < 0) throw new CogError('graphics: protected, stale or invalid drawing display request');
    if (status !== (mutation ? 0 : packet.length)) throw new CogError('graphics: invalid drawing display reply');
    if (operation === 209) this.#quotaUpload = new DataView(this.#host.memory.readBytes(this.#dataAt + offset + 16,4).slice().buffer).getUint32(0,true);
    if (operation === 211 || operation === 212) this.#quotaUpload = null;
    return mutation ? UNSPECIFIED : [...this.#host.memory.readBytes(this.#dataAt + offset + 8, value.length)].map(BigInt);
  }
  /** @param {number} op operation @param {number} target image ID @param {string} path resolved VM path */
  bitmapFileCall(op, target, path, preference = 64) {
    if (this.#bitmapInterrupted) {
      this.#bitmapInterrupted = false; this.#beforeControl(true); throw new Interrupt('interrupted');
    }
    const offset = op === 207 ? 4 : 0;
    const request = offset ? 15 : 12;
    const full = this.resolve(path), encoded = new TextEncoder().encode(full);
    const who = op === 207 ? 'load-image' : 'save-image';
    if (encoded.length > 1000 || full.includes('\0')) throw new CogError(`${who}: invalid/long path: ${path}`);
    if (this.#stuck || (this.#cursor >= this.#log.length &&
        (this.#log.length + 4 > LINE_CALLS || this.#logged + encoded.length + 12 + offset > LINE_BYTES)))
      { this.#cancelQuota(); throw new CogError(`${who}: reference replay capacity exhausted: ${path}`); }
    this.flushConsole();
    const packet = new Uint8Array(offset + 12 + encoded.length), view = new DataView(packet.buffer, offset);
    if (offset) new DataView(packet.buffer).setUint32(0, preference, true);
    view.setUint32(0, target, true); view.setUint32(4, op, true); packet.set(encoded, offset + 12);
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.graphics && entry.args[0] === request);
    if (this.#stuck || (this.#cursor >= this.#log.length &&
        (this.#log.length + 1 > LINE_CALLS || this.#logged + packet.length > LINE_BYTES)))
      { this.#cancelQuota(); throw new CogError(`${who}: reference replay capacity exhausted: ${path}`); }
    this.#host.memory.writeBytes(this.#dataAt, packet);
    const status = this.#call(SYSCALL.graphics, request, this.#dataAt, packet.length);
    if (status !== packet.length) throw new CogError(`${who}: PNG/file operation refused: ${path}`);
    const reply = this.#host.memory.readBytes(this.#dataAt, packet.length);
    return BigInt(new DataView(reply.buffer, reply.byteOffset, reply.length).getUint32(offset + 8, true));
  }
  /** @param {number} preference */
  bitmapLimit(preference) {
    this.flushConsole();
    const packet = new Uint8Array(4);
    const view = new DataView(packet.buffer);
    view.setUint32(0,preference,true);
    this.#host.memory.writeBytes(this.#dataAt,packet);
    if (this.#call(SYSCALL.graphics,16,this.#dataAt,4) !== 4) throw new CogError('bitmap-limit: unsupported request');
    packet.set(this.#host.memory.readBytes(this.#dataAt,4));
    const limit = view.getUint32(0,true);
    if (limit < 1 || limit > preference) throw new CogError('bitmap-limit: invalid reply');
    return BigInt(limit);
  }
  interruptBitmap() { this.#bitmapInterrupted = true; }

  /** Deliver default-console output/mutations and consume the first refusal. */
  flushConsole() {
    const graphics = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && graphics?.number === SYSCALL.graphics && graphics.args[0] === 10);
    if (this.#call(SYSCALL.graphics, 10, 0, 0) < 0) throw new CogError('graphics: protected, stale or invalid display request');
    const index = this.#flushCursor++;
    const recorded = this.#flushes[index];
    const hasHandle = recorded ?? this.#consoleFd >= 0;
    if (recorded === undefined) this.#flushes.push(hasHandle);
    // Private acquisition can occur later in a pending datum. Replaying an
    // earlier no-fd barrier must not insert a new syscall or repeat its output.
    if (!hasHandle) { this.#beforeControl(recorded !== undefined); return; }
    const saved = this.#targetFd;
    this.#targetFd = -1;
    try { this.consoleControl(CONSOLE_CONTROL.flush, new Uint8Array(0)); }
    catch (error) {
      if (error instanceof FileFailure) throw new CogError(`console-flush: ${error.reason}: ${error.path}`, 'LispFileError');
      throw error;
    }
    finally { this.#targetFd = saved; }
  }

  /** @param {object} port identity @param {() => void} undo logical state snapshot */
  rememberPort(port, undo) { if (!this.#portUndo.has(port)) this.#portUndo.set(port, undo); }
  /** @param {string} path normalized terminal path @param {number} flags mode @returns {number} live descriptor */
  openTerminal(path, flags) { this.flushConsole(); return this.#open(path, flags); }
  /** @param {number} fd descriptor */
  closeTerminal(fd) {
    this.flushConsole();
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.close && entry.args[0] === fd);
    const status = this.#call(SYSCALL.close, fd);
    if (status < 0) throw new FileFailure('/dev/console', status);
  }
  /** @param {number} fd descriptor @param {() => import('./values.js').Value} body builtin dispatch @returns {import('./values.js').Value} result */
  withTerminal(fd, body) {
    const saved = this.#targetFd;
    this.#targetFd = fd;
    try { return body(); } finally { this.#targetFd = saved; }
  }
  /** @param {number} fd descriptor @param {string} text live UTF-8 output */
  writeTerminal(fd, text) {
    this.flushConsole();
    const chars = Array.from(text);
    for (let at = 0; at < chars.length; at += 768) {
      const bytes = new TextEncoder().encode(chars.slice(at, at + 768).join(''));
      const args = [fd, this.#dataAt, bytes.length, 0];
      const entry = this.#log[this.#cursor];
      this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.write_file && entry.args.every((v, i) => v === args[i]));
      this.#host.memory.writeBytes(this.#dataAt, bytes);
      const status = this.#call(SYSCALL.write_file, ...args);
      if (status !== bytes.length) throw new FileFailure('/dev/console', status < 0 ? status : STATUS.invalid);
    }
  }
  /** @param {number} fd descriptor @returns {string} one accepted line/piece, decoded as UTF-8 */
  readTerminal(fd) {
    this.flushConsole();
    const args = [fd, this.#dataAt, this.#capacity, 0];
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.read && entry.args.every((v, i) => v === args[i]));
    const status = this.#call(SYSCALL.read, ...args);
    if (status < 0) throw new FileFailure('/dev/console', status);
    return new TextDecoder().decode(this.#host.memory.readBytes(this.#dataAt, status));
  }

  /** @param {number} fd descriptor @param {number} count requested bytes @param {string} path error path @returns {Uint8Array} raw bytes */
  readBytes(fd, count, path) {
    this.flushConsole();
    const args = [fd, this.#dataAt, Math.min(count, this.#capacity), 0];
    const entry = this.#log[this.#cursor];
    this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.read && entry.args.every((v, i) => v === args[i]));
    const size = this.#call(SYSCALL.read, ...args);
    if (size < 0) throw new FileFailure(path, size);
    return this.#host.memory.readBytes(this.#dataAt, size).slice();
  }
  /** @param {string} path prospective fresh root @returns {boolean} host-attested, submount-free tree */
  safeExtraction(path) {
    let fd = -1;
    try {
      const full = this.resolve(path);
      const parent = full.slice(0, full.lastIndexOf('/')) || '/';
      const name = new TextEncoder().encode(full);
      if (4 + name.length > this.#capacity) return false;
      const buffer = new Uint8Array(4 + name.length);
      buffer.set(name, 4);
      this.flushConsole();
      fd = this.#open(parent, OPEN.read);
      const args = [fd, EXTRACTION_SAFE_QUERY, this.#dataAt, buffer.length];
      const entry = this.#log[this.#cursor];
      this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.control && entry.args.every((v, i) => v === args[i]));
      this.#host.memory.writeBytes(this.#dataAt, buffer);
      const count = this.#call(SYSCALL.control, ...args);
      return count === 1 && this.#host.memory.readU8(this.#dataAt) === 1;
    } catch (error) {
      if (error instanceof FileFailure) return false;
      throw error;
    } finally {
      if (fd >= 0) this.#call(SYSCALL.close, fd);
    }
  }

  /** @param {number} fd descriptor @param {Uint8Array} bytes octets @param {string} path error path */
  writeBytes(fd, bytes, path) {
    this.flushConsole();
    for (let at = 0; at < bytes.length;) {
      const part = bytes.subarray(at, at + this.#capacity);
      const args = [fd, this.#dataAt, part.length, 0];
      const entry = this.#log[this.#cursor];
      this.#beforeControl(!this.#stuck && entry?.number === SYSCALL.write_file && entry.args.every((v, i) => v === args[i]));
      this.#host.memory.writeBytes(this.#dataAt, part);
      const size = this.#call(SYSCALL.write_file, ...args);
      if (size <= 0) throw new FileFailure(path, size < 0 ? size : STATUS.invalid);
      at += size;
    }
  }

  /**
   * Whether anything, a file or a directory, is at a path.
   *
   * @param {string} path the path
   * @returns {boolean} whether it opens
   */
  exists(path) {
    this.flushConsole();
    let full;
    try {
      full = this.resolve(path);
    } catch {
      return false;
    }
    const fd = this.#call(SYSCALL.open, this.#stagePath(full), OPEN.read);
    if (fd < 0) return false;
    this.#call(SYSCALL.close, fd);
    return true;
  }

  /**
   * Remove a file or an empty directory.
   *
   * @param {string} path the path
   * @returns {void}
   * @throws {FileFailure} when it cannot be removed
   */
  remove(path) {
    this.flushConsole();
    const full = this.resolve(path);
    const status = this.#call(SYSCALL.unlink, this.#stagePath(full));
    if (status < 0) throw new FileFailure(full, status);
  }

  /**
   * Make a directory below one that is there.
   *
   * @param {string} path the new directory
   * @returns {void}
   * @throws {FileFailure} when it cannot be made
   */
  makeDirectory(path) {
    this.flushConsole();
    const full = this.resolve(path);
    const status = this.#call(SYSCALL.mkdir, this.#stagePath(full));
    if (status < 0) throw new FileFailure(full, status);
  }

  /**
   * The names in a directory, in the order the filesystem keeps them, without
   * `.` and `..`.
   *
   * @param {string} path the directory
   * @returns {string[]} its names
   * @throws {FileFailure} when it is not a directory that opens
   */
  list(path) {
    this.flushConsole();
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    /** @type {string[]} */
    const names = [];
    for (let index = 2; ; index += 1) {
      const count = this.#call(SYSCALL.scan, fd, index, this.#dataAt, this.#capacity);
      if (count < 0) {
        this.#call(SYSCALL.close, fd);
        throw new FileFailure(full, count);
      }
      if (count === 0) break;
      names.push(new TextDecoder().decode(this.#host.memory.readBytes(this.#dataAt, count)));
    }
    this.#call(SYSCALL.close, fd);
    return names;
  }

  /**
   * Whether a path is a directory: one answers `scan`, a file does not.
   *
   * @param {string} path the path
   * @returns {boolean} whether it is a directory
   */
  isDirectory(path) {
    this.flushConsole();
    let full;
    try {
      full = this.resolve(path);
    } catch {
      return false;
    }
    const fd = this.#call(SYSCALL.open, this.#stagePath(full), OPEN.read);
    if (fd < 0) return false;
    const entry = this.#call(SYSCALL.scan, fd, 0, this.#dataAt, this.#capacity);
    this.#call(SYSCALL.close, fd);
    return entry >= 0;
  }

  /**
   * Make a directory the current one.
   *
   * @param {string} path the directory
   * @returns {string} it, absolute
   * @throws {FileFailure} when it is not a directory
   */
  changeDirectory(path) {
    this.flushConsole();
    const full = this.resolve(path);
    const fd = this.#open(full, OPEN.read);
    const entry = this.#call(SYSCALL.scan, fd, 0, this.#dataAt, this.#capacity);
    this.#call(SYSCALL.close, fd);
    if (entry < 0) throw new FileFailure(full, entry);
    this.#cwd = full;
    return full;
  }
}

/**
 * Bind the procedures a program reaches the machine's directories with. cog-lisp
 * has files but no directories, so these are wdos's own; they fail as cog-lisp's
 * file procedures fail, with a condition `file-error?` answers and words such as
 * `directory-list: not a directory: /etc/init.lisp`.
 *
 * - `(current-directory)`: the directory a relative path starts from.
 * - `(change-directory path)`: make it another, and answer it, absolute.
 * - `(directory-list path)`: the names in a directory, without `.` and `..`.
 * - `(directory? path)`: whether a directory is there.
 * - `(make-directory path)`: make one below a directory that is there.
 * - `(clear)` / `(console-clear!)`: flush output and control the console handle.
 *
 * @param {import('./interpreter.js').Interpreter} interp the session
 * @param {HostFiles} files the machine's files
 * @returns {void}
 */
export function installSystem(interp, files) {
  interp.isDirectory = (name) => files.isDirectory(name);
  interp.absoluteFilePath = (name) => files.resolve(name);
  interp.primitive('%audio-plan', 2, 2, ([clip,gain]) => {
    if (!(clip instanceof LispRecord) || !isNumber(gain)) throw new CogError('audio: invalid operation plan');
    return BigInt(files.audioPlan(clip,toFloat(gain)));
  });
  interp.primitive('%audio-cache!', 2, 2, ([clip,generation]) => {
    if (!(clip instanceof LispRecord) || typeof generation !== 'bigint' || generation < 1n || generation > 4294967295n)
      throw new CogError('audio: invalid cache receipt');
    files.audioCache(clip,Number(generation)); return UNSPECIFIED;
  });
  interp.primitive('%audio-voice-receipt', 1, 1, ([voice]) => {
    if (!(voice instanceof LispRecord)) throw new CogError('audio: invalid voice receipt');
    return files.audioVoiceReceipt(voice);
  });
  interp.primitive('%audio-stream-receipt', 1, 1, ([token]) => {
    if(!(token instanceof LispRecord))throw new CogError('audio: invalid stream receipt');
    return files.audioStreamReceipt(token);
  });
  interp.primitive('%audio-f64', 1, 1, ([gain]) => {
    if (!isNumber(gain)) throw new CogError('audio-play!: invalid gain');
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0,toFloat(gain),true);
    return Array.from(bytes,BigInt);
  });
  interp.primitive('%audio-get-f64', 2, 2, ([bytes,at]) => {
    if (!Array.isArray(bytes) || typeof at!=='bigint' || at<0n || at>BigInt(bytes.length-8) ||
        bytes.some(v=>typeof v!=='bigint'||v<0n||v>255n)) throw new CogError('audio: invalid scalar reply');
    const data=Uint8Array.from(bytes,Number);
    return new DataView(data.buffer).getFloat64(Number(at),true);
  });
  interp.primitive('%sprite-f64', 2, 2, ([bytes,at]) => {
    if (!Array.isArray(bytes) || typeof at !== 'bigint' || at < 0n || at > BigInt(bytes.length - 8) ||
        bytes.some(v=>typeof v!=='bigint'||v<0n||v>255n)) throw new CogError('sprite: invalid scalar reply');
    const data=Uint8Array.from(bytes,Number);
    return new DataView(data.buffer).getFloat64(Number(at),true);
  });
  interp.primitive('%audio-reserve', 1, 1, ([calls]) => { files.reserveAudioPlan(Number(calls)); return UNSPECIFIED; });
  interp.primitive('%clipboard-exchange', 2, 2, ([op,text]) => {
    if (typeof op!=='bigint' || op<0n || op>3n || !(text instanceof MString)) throw new CogError('clipboard: invalid operation');
    const result=files.clipboardExchange(Number(op),text.text);
    return typeof result==='number' ? BigInt(result) : typeof result==='string' ? new MString(result) : result;
  });
  interp.primitive('%clipboard-preflight', 1, 1, ([text]) => {
    if (!(text instanceof MString)) throw new CogError('clipboard-write-text!: expected a string','LispError',[sym('invalid')]);
    try { clipboardBytes(text.text); }
    catch (error) {
      const reason=clipboardFailure(error)===CS.limit ? 'limit' : 'invalid';
      throw new CogError(`clipboard-write-text!: clipboard ${reason}`,'LispError',[sym(reason)]);
    }
    return UNSPECIFIED;
  });
  interp.primitive('%audio-control', 2, 2, ([request,data]) => {
    if (typeof request !== 'bigint' || !Array.isArray(data) || data.length > (request===35n?3840:128) ||
        data.some(v => typeof v !== 'bigint' || v < 0n || v > 255n)) throw new CogError('audio: invalid packet');
    const result = files.audioControl(Number(request), Uint8Array.from(data,Number));
    return typeof result === 'number' ? BigInt(result) : Array.from(result,BigInt);
  });
  interp.primitive('%audio-writer-control', 2, 2, ([request,data]) => {
    if (typeof request !== 'bigint' || !Array.isArray(data) || data.length > 128 ||
        data.some(v => typeof v !== 'bigint' || v < 0n || v > 255n)) throw new CogError('audio: invalid packet');
    const result = files.audioControl(Number(request), Uint8Array.from(data,Number), true);
    return typeof result === 'number' ? BigInt(result) : Array.from(result,BigInt);
  });
  interp.primitive('%audio-write', 1, 1, ([data]) => {
    if (!Array.isArray(data) || data.length > 3840 || data.some(v => typeof v !== 'bigint' || v < 0n || v > 255n)) throw new CogError('audio: invalid PCM bytes');
    return BigInt(files.audioWrite(Uint8Array.from(data,Number)));
  });
  interp.primitive('%graphics-call', 3, 3, ([request, target, value]) => files.graphicsCall(Number(request), Number(target), /** @type {import('./values.js').Value} */ (value)));
  const bitmapKey = sym('bitmap-limit');
  const bitmapPreference = () => {
    const table = interp.globals.get(sym('*env*'))?.value;
    if (table instanceof HashTable) for (const {key,value} of table.map.values()) {
      if (key === bitmapKey) return typeof value === 'bigint' && value >= 1n && value <= 256n ? Number(value) : 64;
    }
    return 64;
  };
  interp.primitive('bitmap-limit', 0, 0, () => files.bitmapLimit(bitmapPreference()));
  interp.primitive('%graphics-text-call', 3, 3, ([target, operation, value]) => {
    if (typeof target !== 'bigint' || target < 1n || target > 0xffffffffn ||
        typeof operation !== 'bigint' || operation < 0n || operation > 0xffffffffn)
      throw new CogError('graphics: invalid drawing target or operation');
    return files.graphicsTextCall(Number(target), Number(operation), /** @type {import('./values.js').Value} */ (value),
      [200n,203n,204n,209n,429n].includes(operation) ? bitmapPreference() : 64);
  });
  interp.primitive('%bitmap-file-call', 3, 3, ([op, target, name]) => {
    if (typeof op !== 'bigint' || (op !== 207n && op !== 208n) ||
        typeof target !== 'bigint' || target < 1n || target > 0xffffffffn || !(name instanceof MString))
      throw new CogError('bitmap file: invalid operation, ID or path');
    return files.bitmapFileCall(Number(op), Number(target), interp.resolvePath(name.text), op === 207n ? bitmapPreference() : 64);
  });
  interp.defineGlobal(sym('internal-time-units-per-second'), 1000n);
  interp.primitive('get-internal-real-time', 0, 0, () => files.realTime());
  interp.primitive('display-size', 0, 0, () => files.displaySize());
  interp.primitive('wait-frame', 0, 0, () => { files.waitFrame(); return UNSPECIFIED; });
  /** @param {import('./values.js').Value} port port @param {number} flags requested mode */
  const checkTerminal = (port, flags) => {
    if (!(port instanceof InputPort || port instanceof OutputPort)) return;
    const state = interp.terminalPorts.get(port);
    if (state === undefined) return;
    const closed = state.closed;
    const chars = port instanceof InputPort ? port.chars.slice() : [];
    const pos = port instanceof InputPort ? port.pos : 0;
    const peek = port instanceof InputPort ? port.bytePeek : null;
    files.rememberPort(port, () => {
      state.closed = closed;
      if (port instanceof InputPort) { port.chars = chars.slice(); port.pos = pos; port.bytePeek = peek; }
    });
    if (state.closed || (state.flags & flags) !== flags) throw new CogError('terminal port: closed or wrong mode', 'LispFileError');
  };
  interp.checkTerminal = checkTerminal;
  interp.openTerminal = (name, flags) => {
    const path = files.resolve(name);
    if (flags !== 3 && path !== '/dev/console' && path !== '/dev/tty') return null;
    const fd = guarded('open-terminal', () => files.openTerminal(path, flags));
    const sink = (/** @type {string} */ text) => guarded('write-terminal', () => files.writeTerminal(fd, text));
    const port = flags === OPEN.read ? new InputPort('') : flags === OPEN.write ? new OutputPort(sink) : new TerminalPort(sink);
    interp.terminalPorts.set(port, { fd, path, flags, closed: false });
    return port;
  };
  interp.closeTerminal = (port) => {
    if (!(port instanceof InputPort || port instanceof OutputPort)) return false;
    const state = interp.terminalPorts.get(port);
    if (state === undefined) return false;
    if (!state.closed) {
      checkTerminal(port, 0);
      guarded('close-port', () => files.closeTerminal(state.fd));
      state.closed = true;
    }
    return true;
  };
  interp.refillTerminal = (port) => {
    const state = interp.terminalPorts.get(port);
    if (state === undefined) return false;
    checkTerminal(port, OPEN.read);
    if (port.pos >= port.chars.length) port.chars.push(...Array.from(guarded('read-terminal', () => files.readTerminal(state.fd))));
    return true;
  };
  const env = new HashTable('eq');
  const key = sym('tab-width');
  env.map.set(key, { key, value: 8n });
  env.map.set(bitmapKey, {key:bitmapKey, value:64n});
  interp.defineGlobal(sym('*env*'), env);
  /**
   * @param {string} who the procedure
   * @param {import('./values.js').Value} value its argument
   * @returns {string} the path
   */
  const path = (who, value) => {
    if (!(value instanceof MString)) throw new CogError(`${who}: not a string: ${String(value)}`);
    return value.text;
  };
  /**
   * A call that turns a failed file call into cog-lisp's file error.
   *
   * @template T
   * @param {string} who the procedure
   * @param {() => T} body the call
   * @returns {T} what it answered
   */
  const guarded = (who, body) => {
    try {
      return body();
    } catch (error) {
      if (error instanceof FileFailure) throw new CogError(`${who}: ${error.reason}: ${error.path}`, 'LispFileError');
      if (error instanceof Transfer) throw error;
      throw error;
    }
  };
  interp.primitive('binary-port?', 1, 1, ([port]) =>
    (port instanceof InputPort || port instanceof OutputPort) && port.binary);
  interp.primitive('textual-port?', 1, 1, ([port]) =>
    (port instanceof InputPort || port instanceof OutputPort) && !port.binary);
  interp.primitive('%binary-open', 2, 2, ([name, flags]) => {
    if (flags !== 1n && flags !== 14n) throw new CogError('binary port: invalid mode');
    const full = files.resolve(path('open-binary-file', name));
    const fd = guarded('open-binary-file', () => files.openTerminal(full, Number(flags)));
    const port = flags === 1n ? new InputPort('') : new OutputPort();
    port.binary = true;
    interp.terminalPorts.set(port, { fd, path: full, flags: flags === 1n ? 1 : 2, closed: false });
    return port;
  });
  /** @param {import('./values.js').Value} port value @param {number} mode required access */
  const binaryState = (port, mode) => {
    if (!(port instanceof InputPort || port instanceof OutputPort) || !port.binary)
      throw new CogError('binary port: expected a binary port');
    checkTerminal(port, mode);
    const state = interp.terminalPorts.get(port);
    if (state === undefined) throw new CogError('binary port: no live descriptor');
    return state;
  };
  /** @param {import('./values.js').Value} port input @param {import('./values.js').Value} count bytes @returns {import('./values.js').Value} octet vector or EOF */
  const binaryRead = (port, count) => {
    const state = binaryState(port, 1);
    if (typeof count !== 'bigint' || count < 0n || count > 2147483647n) throw new CogError('read-bytevector: invalid count');
    if (count === 0n) return [];
    if (port.bytePeek !== null) {
      const byte = port.bytePeek;
      port.bytePeek = null;
      return [BigInt(byte)];
    }
    const bytes = guarded('read-bytevector', () => files.readBytes(state.fd, Number(count), state.path));
    return bytes.length === 0 ? EOF : Array.from(bytes, BigInt);
  };
  interp.primitive('%binary-read', 2, 2, ([port, count]) => binaryRead(port, count));
  interp.primitive('%binary-peek', 1, 1, ([port]) => {
    binaryState(port, 1);
    if (port.bytePeek !== null) return BigInt(port.bytePeek);
    const bytes = binaryRead(port, 1n);
    if (bytes === EOF) return EOF;
    port.bytePeek = Number(bytes[0]);
    return bytes[0];
  });
  interp.primitive('%binary-write', 4, 4, ([port, data, start, end]) => {
    const state = binaryState(port, 2);
    if (!Array.isArray(data) || typeof start !== 'bigint' || typeof end !== 'bigint' ||
        start < 0n || end < start || end > BigInt(data.length) ||
        !data.slice(Number(start), Number(end)).every(v => typeof v === 'bigint' && v >= 0n && v <= 255n))
      throw new CogError('write-bytevector: invalid bytes or range');
    guarded('write-bytevector', () => files.writeBytes(state.fd, Uint8Array.from(data.slice(Number(start), Number(end)), Number), state.path));
    return UNSPECIFIED;
  });
  interp.consoleFlush = () => guarded('console-flush', () => files.flushConsole());
  interp.primitive('filesystem-safe-extraction?', 1, 1, ([name]) =>
    files.safeExtraction(interp.resolvePath(path('filesystem-safe-extraction?', name))));
  interp.primitive('current-directory', 0, 0, () => new MString(files.cwd));
  for (const name of ['clear', 'console-clear!']) {
    interp.primitive(name, 0, 0, () =>
      guarded(name, () => {
        files.clearConsole();
        return UNSPECIFIED;
      }),
    );
  }
  /**
   * @param {number} request operation
   * @param {number} size packet size
   * @returns {Uint8Array} a query buffer
   */
  const query = (request, size) => files.consoleControl(request, new Uint8Array(size));
  /** @param {Uint8Array} bytes reply @returns {DataView} decoded reply */
  const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** @param {string} who caller @param {unknown} value coordinate @returns {number} signed 32-bit coordinate */
  const coordinate = (who, value) => {
    if (typeof value !== 'bigint' || value < -2147483648n || value > 2147483647n) {
      throw new CogError(`${who}: coordinate must be a signed 32-bit exact integer`);
    }
    return Number(value);
  };
  /** @param {string} who caller @param {unknown} value flag @returns {boolean} strict flag */
  const boolean = (who, value) => {
    if (typeof value !== 'boolean') throw new CogError(`${who}: expected a boolean`);
    return value;
  };
  /** @param {string} who caller @param {unknown} value color @returns {number[]} validated RGBA */
  const channels = (who, value) => {
    if (!(value instanceof LispRecord) || interp.standardColorType === null || value.type !== interp.standardColorType) {
      throw new CogError(`${who}: not a color`);
    }
    if (value.fields.length !== 4 || !value.fields.every((v) => typeof v === 'bigint' && v >= 0n && v <= 255n)) {
      throw new CogError(`${who}: invalid color channels`);
    }
    return value.fields.map(Number);
  };
  /** @param {number[]} rgba channels @returns {LispRecord} canonical library record */
  const colorRecord = (rgba) => {
    if (interp.standardColorType === null) throw new CogError('console-colors: standard color library unavailable');
    return new LispRecord(interp.standardColorType, rgba.map(BigInt));
  };
  interp.primitive('console-size', 0, 0, () => guarded('console-size', () => {
    const data = view(query(CONSOLE_CONTROL.getSize, 8));
    return list([BigInt(data.getUint32(0, true)), BigInt(data.getUint32(4, true))]);
  }));
  interp.primitive('console-position', 0, 0, () => guarded('console-position', () => {
    const data = view(query(CONSOLE_CONTROL.getPosition, 8));
    return list([BigInt(data.getInt32(0, true)), BigInt(data.getInt32(4, true))]);
  }));
  interp.primitive('console-reserved-top', 0, 0, () => guarded('console-reserved-top', () =>
    BigInt(view(query(CONSOLE_CONTROL.getReservedTop, 4)).getUint32(0, true))));
  /** @param {import('./values.js').Value} rows requested top rows @returns {bigint} release receipt */
  const reserveTop = rows => {
    if (typeof rows !== 'bigint' || rows < 1n || rows > 64n) throw new CogError('console-reserve-top!: expected 1..64 exact rows');
    const packet = new Uint8Array(8);
    view(packet).setUint32(0, Number(rows), true);
    const reply = files.consoleControl(CONSOLE_CONTROL.reserveTop, packet);
    return BigInt(view(reply).getUint32(4, true));
  };
  /** @param {import('./values.js').Value} token release receipt */
  const releaseTop = token => {
    if (typeof token !== 'bigint' || token < 1n || token > 4294967295n) throw new CogError('console-release-top!: expected a reservation receipt');
    const packet = new Uint8Array(4);
    view(packet).setUint32(0, Number(token), true);
    files.consoleControl(CONSOLE_CONTROL.releaseTop, packet);
  };
  interp.primitive('console-reserve-top!', 1, 1, ([rows]) => guarded('console-reserve-top!', () => reserveTop(rows)));
  interp.primitive('console-release-top!', 1, 1, ([token]) => guarded('console-release-top!', () => { releaseTop(token); return UNSPECIFIED; }));
  interp.primitive('with-console-reserved-top', 2, 2, ([rows, thunk]) => {
    if (!(thunk instanceof Procedure)) throw new CogError('with-console-reserved-top: not a procedure');
    return guarded('with-console-reserved-top', () => {
      const token = reserveTop(rows);
      let pending = false;
      try { return interp.apply(thunk, []); }
      catch (error) { pending = error instanceof Pending; throw error; }
      finally { if (!pending) releaseTop(token); }
    });
  });
  const saveScreen = () => BigInt(view(files.consoleControl(CONSOLE_CONTROL.saveScreen, new Uint8Array(4))).getUint32(0, true));
  /** @param {import('./values.js').Value} token screen receipt */
  const restoreScreen = token => {
    if (typeof token !== 'bigint' || token < 1n || token > 4294967295n) throw new CogError('console-restore-screen!: expected a screen receipt');
    const packet = new Uint8Array(4);
    view(packet).setUint32(0, Number(token), true);
    files.consoleControl(CONSOLE_CONTROL.restoreScreen, packet);
  };
  interp.primitive('console-save-screen!', 0, 0, () => guarded('console-save-screen!', saveScreen));
  interp.primitive('console-restore-screen!', 1, 1, ([token]) => guarded('console-restore-screen!', () => { restoreScreen(token); return UNSPECIFIED; }));
  interp.primitive('with-console-screen', 1, 1, ([thunk]) => {
    if (!(thunk instanceof Procedure)) throw new CogError('with-console-screen: not a procedure');
    return guarded('with-console-screen', () => {
      const token = saveScreen();
      let pending = false;
      try { return interp.apply(thunk, []); }
      catch (error) { pending = error instanceof Pending; throw error; }
      finally { if (!pending) restoreScreen(token); }
    });
  });
  interp.primitive('set-console-position!', 2, 2, ([column, row]) => {
    const packet = new Uint8Array(8);
    const data = view(packet);
    data.setInt32(0, coordinate('set-console-position!', column), true);
    data.setInt32(4, coordinate('set-console-position!', row), true);
    return guarded('set-console-position!', () => {
      files.consoleControl(CONSOLE_CONTROL.setPosition, packet);
      return UNSPECIFIED;
    });
  });
  interp.primitive('console-colors', 0, 0, () => guarded('console-colors', () => {
    const packet = query(CONSOLE_CONTROL.getColors, 8);
    return list([colorRecord([...packet.subarray(0, 4)]), colorRecord([...packet.subarray(4, 8)])]);
  }));
  interp.primitive('set-console-colors!', 2, 2, ([foreground, background]) => {
    const packet = Uint8Array.from([...channels('set-console-colors!', foreground), ...channels('set-console-colors!', background)]);
    return guarded('set-console-colors!', () => {
      files.consoleControl(CONSOLE_CONTROL.setColors, packet);
      return UNSPECIFIED;
    });
  });
  for (const [name, get, set] of /** @type {[string, number, number][]} */ ([
    ['inverse', CONSOLE_CONTROL.getInverse, CONSOLE_CONTROL.setInverse],
    ['cursor-visible', CONSOLE_CONTROL.getCursorVisible, CONSOLE_CONTROL.setCursorVisible],
    ['cursor-blink', CONSOLE_CONTROL.getCursorBlink, CONSOLE_CONTROL.setCursorBlink],
  ])) {
    interp.primitive(`console-${name}?`, 0, 0, () => guarded(`console-${name}?`, () =>
      view(query(get, 4)).getUint32(0, true) === 1));
    interp.primitive(`set-console-${name}!`, 1, 1, ([value]) => {
      const packet = new Uint8Array(4);
      view(packet).setUint32(0, boolean(`set-console-${name}!`, value) ? 1 : 0, true);
      return guarded(`set-console-${name}!`, () => {
        files.consoleControl(set, packet);
        return UNSPECIFIED;
      });
    });
  }
  interp.primitive('console-tab-width', 0, 0, () => guarded('console-tab-width', () =>
    view(query(CONSOLE_CONTROL.getTabWidth, 8)).getBigUint64(0, true)));
  interp.primitive('console-flush', 0, 0, () => guarded('console-flush', () => {
    files.flushConsole();
    return UNSPECIFIED;
  }));
  const inputMode = () => {
    const mode = view(query(CONSOLE_CONTROL.getInputMode, 4)).getUint32(0, true);
    if (mode > 1) throw new CogError('console-input-mode: invalid mode reply');
    return sym(mode === 1 ? 'raw' : 'line');
  };
  /** @param {import('./values.js').Value} mode validated mode */
  const setInputMode = (mode) => {
    const packet = new Uint8Array(4);
    view(packet).setUint32(0, mode === sym('raw') ? 1 : 0, true);
    files.consoleControl(CONSOLE_CONTROL.setInputMode, packet);
  };
  const subscription = () => files.consoleControl(CONSOLE_CONTROL.getInputSubscription, new Uint8Array(16));
  /** @param {Uint8Array} packet selection */
  const select = (packet) => files.consoleControl(CONSOLE_CONTROL.setInputSubscription, packet);
  /** Restore ownership even when the first delivery barrier refuses drawing.
   * @param {Uint8Array} packet saved selection */
  const restoreSelection = (packet) => {
    try { select(packet); }
    catch (error) { select(packet); throw error; }
  };
  interp.primitive('%input-read-bytes', 1, 1, ([timeout]) => guarded('input-read-event', () => {
    const packet = new Uint8Array(3072);
    view(packet).setUint32(0, 1, true);
    view(packet).setInt32(4, Number(timeout), true);
    view(packet).setUint32(8, packet.length, true);
    return [...files.consoleControl(CONSOLE_CONTROL.readInputEvent, packet)].map(BigInt);
  }));
  interp.primitive('%input-scope', 2, 2, ([mask, thunk]) => guarded('with-input-events', () => {
    if (!(thunk instanceof Procedure) || typeof mask !== 'bigint') throw new CogError('with-input-events: invalid selection');
    const caps = files.consoleControl(CONSOLE_CONTROL.inputCapabilities, new Uint8Array(16));
    if (view(caps).getUint32(0,true) !== 1 || view(caps).getUint32(4,true) !== 3072 ||
        (view(caps).getUint32(8,true) & Number(mask)) !== Number(mask) ||
        (view(caps).getUint32(8,true) & 19) !== 19 ||
        view(caps).getUint32(12,true) !== 0) throw new CogError('with-input-events: unsupported capability');
    const saved = subscription(), packet = new Uint8Array(16);
    view(packet).setUint32(0,1,true); view(packet).setUint32(4,2,true); view(packet).setUint32(8,Number(mask),true);
    select(packet);
    let pending = false;
    try { return interp.apply(thunk, []); }
    catch (error) { pending = error instanceof Pending; throw error; }
    finally { if (!pending) restoreSelection(saved); }
  }));
  interp.primitive('set-input-text-caret!', 3, 3, ([x,y,height]) => guarded('set-input-text-caret!', () => {
    const values = [x,y,height].map(n => {
      if (!isNumber(n)) throw new CogError('set-input-text-caret!: expected finite real coordinates');
      const value = toFloat(n);
      if (!Number.isFinite(value)) throw new CogError('set-input-text-caret!: expected finite real coordinates');
      return value;
    });
    if ((values[2] ?? 0) <= 0) throw new CogError('set-input-text-caret!: height must be positive');
    const packet = new Uint8Array(32);
    values.forEach((n,i) => view(packet).setFloat64(i*8,n,true));
    files.consoleControl(CONSOLE_CONTROL.setInputTextCaret,packet);
    return UNSPECIFIED;
  }));
  interp.primitive('set-input-text-cell-caret!', 2, 2, ([column,row]) => guarded('set-input-text-cell-caret!', () => {
    if(typeof column!=='bigint'||typeof row!=='bigint'||column<0n||row<0n||column>2147483647n||row>2147483647n)
      throw new CogError('set-input-text-cell-caret!: expected nonnegative console coordinates');
    const packet=new Uint8Array(32),v=view(packet);
    v.setFloat64(0,Number(column),true);v.setFloat64(8,Number(row),true);v.setFloat64(16,1,true);v.setUint32(24,1,true);
    files.consoleControl(CONSOLE_CONTROL.setInputTextCaret,packet);
    return UNSPECIFIED;
  }));
  interp.primitive('input-position->console-cell', 2, 2, ([x,y]) => guarded('input-position->console-cell', () => {
    const values=[x,y].map(n=>{
      if (!isNumber(n) || !Number.isFinite(toFloat(n))) throw new CogError('input-position->console-cell: expected finite real coordinates');
      return toFloat(n);
    });
    const packet=new Uint8Array(24);
    values.forEach((n,i)=>view(packet).setFloat64(i*8,n,true));
    const reply=files.consoleControl(CONSOLE_CONTROL.positionToConsoleCell,packet),v=view(reply);
    if (v.getUint32(0,true)>1 || reply.subarray(12).some(n=>n!==0) ||
        (v.getUint32(0,true)===0 && reply.subarray(4,12).some(n=>n!==0)))
      throw new CogError('input-position->console-cell: invalid reply');
    return v.getUint32(0,true)===0 ? false : list([BigInt(v.getUint32(4,true)),BigInt(v.getUint32(8,true))]);
  }));
  interp.primitive('set-input-text-context!', 4, 4, ([revision,text,start,end]) => guarded('set-input-text-context!', () => {
    if(typeof revision!=='bigint'||revision<0n||revision>18446744073709551615n||!(text instanceof MString)||
        typeof start!=='bigint'||typeof end!=='bigint'||start<0n||end<start||end>BigInt(Array.from(text.text).length)||
        text.text.length>3000) throw new CogError('set-input-text-context!: invalid revision, Unicode window or scalar selection');
    const data=new TextEncoder().encode(text.text);
    if(data.length>3000 || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text.text))
      throw new CogError('set-input-text-context!: window exceeds 3000 UTF-8 bytes or contains invalid Unicode');
    const packet=new Uint8Array(24+data.length);
    view(packet).setBigUint64(0,revision,true);view(packet).setUint32(8,Number(start),true);
    view(packet).setUint32(12,Number(end),true);view(packet).setUint32(16,data.length,true);packet.set(data,24);
    files.consoleControl(CONSOLE_CONTROL.setInputTextContext,packet);
    return UNSPECIFIED;
  }));
  interp.primitive('console-input-mode', 0, 0, () => guarded('console-input-mode', inputMode));
  interp.primitive('with-console-input-mode', 2, 2, ([mode, thunk]) => {
    if (mode !== sym('raw') && mode !== sym('line')) throw new CogError('with-console-input-mode: expected line or raw');
    if (!(thunk instanceof Procedure)) throw new CogError('with-console-input-mode: not a procedure');
    return guarded('with-console-input-mode', () => {
      const saved = subscription();
      setInputMode(mode);
      let pending = false;
      try { return interp.apply(thunk, []); }
      catch (error) { pending = error instanceof Pending; throw error; }
      finally { if (!pending) restoreSelection(saved); }
    });
  });
  interp.primitive('console-key-down?', 1, 1, ([key]) => {
    const index = key instanceof Sym ? consoleKeyIndex(key.name) : null;
    if (index === null) throw new CogError('console-key-down?: expected a known key symbol');
    const packet = new Uint8Array(4);
    view(packet).setUint32(0, index, true);
    return guarded('console-key-down?', () => view(files.consoleControl(CONSOLE_CONTROL.keyDown, packet)).getUint32(0, true) === 1);
  });
  interp.primitive('console-read-event', 0, 1, ([timeout]) => {
    if (timeout !== undefined && (typeof timeout !== 'bigint' || timeout < 0n || timeout > 2147483647n)) {
      throw new CogError('console-read-event: timeout must be a non-negative signed 32-bit exact integer');
    }
    const packet = new Uint8Array(CONSOLE_EVENT_BYTES);
    view(packet).setInt32(0, timeout === undefined ? -1 : Number(timeout), true);
    return guarded('console-read-event', () => {
      const bytes = files.consoleControl(CONSOLE_CONTROL.readEvent, packet);
      if (bytes.length === 0) return false;
      const data = view(bytes);
      const kind = data.getUint32(0, true), key = data.getUint32(4, true), action = data.getUint32(8, true);
      const character = data.getUint32(12, true), modifiers = data.getUint32(16, true);
      const cols = data.getUint32(20, true), rows = data.getUint32(24, true);
      if (interp.standardConsoleEventType === null || (kind !== 1 && kind !== 2) || modifiers > 15 ||
          (character !== 0xffffffff && (character > 0x10ffff || (character >= 0xd800 && character <= 0xdfff)))) {
        throw new CogError('console-read-event: invalid event reply');
      }
      const name = consoleKeyName(key);
      if (kind === 1 && (name === null || action < 1 || action > 3)) throw new CogError('console-read-event: invalid key action');
      if (kind === 2 && (cols < 1 || rows < 1)) throw new CogError('console-read-event: invalid resize');
      return new LispRecord(interp.standardConsoleEventType, [
        sym(kind === 1 ? 'key' : 'resize'), kind === 1 ? sym(/** @type {string} */ (name)) : false,
        kind === 1 ? sym(/** @type {string} */ (['down', 'up', 'repeat'][action - 1])) : false,
        kind === 1 && character !== 0xffffffff ? char(character) : false,
        BigInt(kind === 1 ? modifiers : 0), BigInt(kind === 2 ? cols : 0), BigInt(kind === 2 ? rows : 0),
      ]);
    });
  });
  /** @param {string} who caller @param {unknown} value dimension @returns {number} non-negative signed 32-bit dimension */
  const dimension = (who, value) => {
    const n = coordinate(who, value);
    if (n < 0) throw new CogError(`${who}: dimension must be non-negative`);
    return n;
  };
  /** @param {string} who caller @param {unknown[]} args optional colors @returns {Uint8Array} flags and RGBA */
  const drawingColors = (who, args) => {
    const packet = new Uint8Array(12);
    view(packet).setUint32(0, args.length === 0 ? 0 : args.length === 1 ? 1 : 3, true);
    if (args.length > 0) packet.set(channels(who, args[0]), 4);
    if (args.length > 1) packet.set(channels(who, args[1]), 8);
    return packet;
  };
  interp.primitive('console-clear-region!', 4, 4, ([column, row, width, height]) => {
    const packet = new Uint8Array(16);
    const data = view(packet);
    data.setInt32(0, coordinate('console-clear-region!', column), true);
    data.setInt32(4, coordinate('console-clear-region!', row), true);
    data.setUint32(8, dimension('console-clear-region!', width), true);
    data.setUint32(12, dimension('console-clear-region!', height), true);
    return guarded('console-clear-region!', () => {
      files.consoleControl(CONSOLE_CONTROL.clearRegion, packet);
      return UNSPECIFIED;
    });
  });
  interp.primitive('console-scroll!', 1, 1, ([lines]) => {
    const packet = new Uint8Array(4);
    view(packet).setInt32(0, coordinate('console-scroll!', lines), true);
    return guarded('console-scroll!', () => {
      files.consoleControl(CONSOLE_CONTROL.scroll, packet);
      return UNSPECIFIED;
    });
  });
  interp.primitive('console-cell', 2, 2, ([column, row]) => {
    const packet = new Uint8Array(16);
    view(packet).setInt32(0, coordinate('console-cell', column), true);
    view(packet).setInt32(4, coordinate('console-cell', row), true);
    return guarded('console-cell', () => {
      const reply = files.consoleControl(CONSOLE_CONTROL.getCell, packet);
      return view(reply).getUint32(0, true) === 0 ? false :
        list([BigInt(view(reply).getUint32(4, true)), colorRecord([...reply.subarray(8, 12)]), colorRecord([...reply.subarray(12, 16)])]);
    });
  });
  interp.primitive('set-console-cell!', 3, 5, ([column, row, glyph, ...colors]) => {
    const packet = new Uint8Array(24);
    const data = view(packet);
    data.setInt32(0, coordinate('set-console-cell!', column), true);
    data.setInt32(4, coordinate('set-console-cell!', row), true);
    const code = dimension('set-console-cell!', glyph);
    if (code > 255) throw new CogError('set-console-cell!: glyph must be an integer from 0 to 255');
    data.setUint32(8, code, true);
    packet.set(drawingColors('set-console-cell!', colors), 12);
    return guarded('set-console-cell!', () => {
      files.consoleControl(CONSOLE_CONTROL.setCell, packet);
      return UNSPECIFIED;
    });
  });
  interp.primitive('console-write-at!', 3, 5, ([column, row, text, ...colors]) => {
    const x = coordinate('console-write-at!', column);
    const y = coordinate('console-write-at!', row);
    if (!(text instanceof MString) || /[\r\n]/u.test(text.text)) throw new CogError('console-write-at!: expected a single-row string');
    const selected = drawingColors('console-write-at!', colors);
    return guarded('console-write-at!', () => {
      const size = view(query(CONSOLE_CONTROL.getSize, 8));
      const width = size.getUint32(0, true);
      const tab = Number(view(query(CONSOLE_CONTROL.getTabWidth, 8)).getBigUint64(0, true));
      // Expand and clip before splitting into bounded packets. Large tabs and
      // far-negative origins never allocate their off-screen padding.
      const glyphs = [];
      let at = x;
      if (y >= 0 && y < size.getUint32(4, true)) {
        for (const char of text.text) {
          if (at >= width) break;
          const code = char.codePointAt(0) ?? 0;
          const remainder = at % tab;
          const end = at + (code === 9 ? tab - (remainder < 0 ? remainder + tab : remainder) : 1);
          for (let i = Math.max(0, at); i < Math.min(width, end); i += 1) glyphs.push(code === 9 ? 32 : code > 255 ? 63 : code);
          at = end;
        }
      }
      for (let offset = 0; offset < glyphs.length; offset += 1024) {
        const packet = new Uint8Array(20 + Math.min(1024, glyphs.length - offset));
        view(packet).setInt32(0, Math.max(0, x) + offset, true);
        view(packet).setInt32(4, y, true);
        packet.set(selected, 8);
        packet.set(glyphs.slice(offset, offset + 1024), 20);
        files.consoleControl(CONSOLE_CONTROL.writeAt, packet);
      }
      return UNSPECIFIED;
    });
  });
  interp.primitive('with-console-state', 1, 1, ([thunk]) => {
    if (!(thunk instanceof Procedure)) throw new CogError('with-console-state: not a procedure');
    return guarded('with-console-state', () => {
      const saved = query(CONSOLE_CONTROL.getState, 32);
      let pending = false;
      try {
        return interp.apply(thunk, []);
      } catch (error) {
        pending = error instanceof Pending;
        throw error;
      } finally {
        if (!pending) files.consoleControl(CONSOLE_CONTROL.setState, saved);
      }
    });
  });
  const operations = new Map([
    ['get-size', 'console-size'], ['get-position', 'console-position'], ['set-position', 'set-console-position!'],
    ['get-colors', 'console-colors'], ['set-colors', 'set-console-colors!'],
    ['get-inverse', 'console-inverse?'], ['set-inverse', 'set-console-inverse!'],
    ['get-cursor-visible', 'console-cursor-visible?'], ['set-cursor-visible', 'set-console-cursor-visible!'],
    ['get-cursor-blink', 'console-cursor-blink?'], ['set-cursor-blink', 'set-console-cursor-blink!'],
    ['clear', 'console-clear!'], ['clear-region', 'console-clear-region!'], ['scroll', 'console-scroll!'],
    ['write-at', 'console-write-at!'], ['get-cell', 'console-cell'], ['set-cell', 'set-console-cell!'],
  ].map(([operation, name]) => [operation, interp.globals.get(sym(/** @type {string} */ (name)))?.value]));
  interp.primitive('console-control', 2, Infinity, ([port, operation, ...args]) => {
    const procedure = operation instanceof Sym ? operations.get(operation.name) : undefined;
    if (!(procedure instanceof Procedure)) throw new CogError('console-control: unknown operation');
    if (!(port instanceof InputPort || port instanceof OutputPort)) throw new CogError('console-control: not a terminal port');
    const state = interp.terminalPorts.get(port);
    if (state === undefined || (state.path !== '/dev/console' && state.path !== '/dev/tty')) throw new CogError('console-control: not a terminal port');
    checkTerminal(port, operation instanceof Sym && operation.name.startsWith('get-') ? 0 : OPEN.write);
    return files.withTerminal(state.fd, () => interp.apply(procedure, args));
  });
  interp.primitive('open-input-output-file', 1, 1, ([path]) => {
    if (!(path instanceof MString)) throw new CogError('open-input-output-file: not a string');
    return /** @type {InputPort} */ (interp.openTerminal?.(interp.resolvePath(path.text), 3));
  });
  interp.primitive('call-with-input-output-file', 2, 2, ([path, thunk]) => {
    if (!(path instanceof MString) || !(thunk instanceof Procedure)) throw new CogError('call-with-input-output-file: invalid arguments');
    const port = /** @type {InputPort} */ (interp.openTerminal?.(interp.resolvePath(path.text), 3));
    let pending = false;
    try { return interp.apply(thunk, [port]); }
    catch (error) { pending = error instanceof Pending; throw error; }
    finally { if (!pending) interp.closeTerminal?.(port); }
  });
  interp.primitive('change-directory', 1, 1, ([p]) =>
    guarded('change-directory', () => new MString(files.changeDirectory(path('change-directory', p)))),
  );
  interp.primitive('%picker-data', 2, 2, ([p, listing]) =>
    guarded('picker', () => new MString(files.metadata(path('picker', p), listing !== false ? 32769 : 16385))));
  interp.primitive('%ls-text', 1, 1, ([p]) =>
    guarded('directory-list', () => new MString(files.metadata(path('directory-list', p), 65537))));
  interp.primitive('directory-list', 1, 1, ([p]) =>
    guarded('directory-list', () => list(files.list(path('directory-list', p)).map((name) => new MString(name)))),
  );
  interp.primitive('directory?', 1, 1, ([p]) => files.isDirectory(path('directory?', p)));
  interp.primitive('make-directory', 1, 1, ([p]) =>
    guarded('make-directory', () => {
      files.makeDirectory(path('make-directory', p));
      return UNSPECIFIED;
    }),
  );
}
