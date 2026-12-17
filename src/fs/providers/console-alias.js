import { ConsoleProvider } from './console.js';
import { OPEN, STATUS } from '../status.js';

/** Directional stdio aliases for a graphical script host. Subclassing retains
 * the existing per-Host console binding and trusted terminal identity. */
export class ConsoleAliasProvider extends ConsoleProvider {
  /** @param {number} mode @param {ConstructorParameters<typeof ConsoleProvider>[0]} [options] */
  constructor(mode, options = {}) {
    super({ ...options, names: ['console'] });
    this.mode = mode; this.aliasSink = options?.sink ?? null;
  }
  /** @param {string} path @param {number} [flags] */
  open(path, flags = OPEN.read) {
    if (path !== '/') return STATUS.notFound;
    if (flags === 0) flags = OPEN.read;
    if (flags !== this.mode) return STATUS.invalid;
    return super.open('/console', flags);
  }
  /** @param {()=>void} clear
   * @param {((request:number,buffer:Uint8Array)=>number|Promise<number>)|null} [control]
   * @param {((buffer:Uint8Array)=>number|Promise<number>)|null} [read]
   * @param {((bytes:Uint8Array)=>number)|null} [sink] */
  forConsole(clear, control = null, read = null, sink = null) {
    return new ConsoleAliasProvider(this.mode, { clear, control, read, sink: sink ?? this.aliasSink });
  }
}
