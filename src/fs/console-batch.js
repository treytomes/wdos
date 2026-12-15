/** Private default-console transport. Explicit terminal controls stay synchronous. */
import { CONSOLE_CONTROL, isConsoleQuery } from './control.js';

export const CONSOLE_BATCH_BYTES = 3072;
/** @typedef {{ request: number, bytes: Uint8Array }} ConsoleCommand */

/** @param {number} request operation @returns {boolean} a batchable mutation */
export function isConsoleMutation(request) {
  return Number.isInteger(request) && request >= 0 && request < CONSOLE_CONTROL.batch && !isConsoleQuery(request);
}

/** @param {Uint8Array} packet original request followed by payload @returns {ConsoleCommand | null} validated envelope */
export function decodeConsoleDeferred(packet) {
  if (packet.length < 4 || packet.length + 4 > CONSOLE_BATCH_BYTES) return null;
  const request = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(0, true);
  return isConsoleMutation(request) ? { request, bytes: packet.slice(4) } : null;
}

/** @param {ConsoleCommand[]} commands owned mutations @returns {Uint8Array} fixed little-endian envelopes */
export function encodeConsoleBatch(commands) {
  const size = commands.reduce((n, c) => n + 8 + c.bytes.length, 0);
  if (size > CONSOLE_BATCH_BYTES) throw new RangeError('console batch exceeds its byte limit');
  const packet = new Uint8Array(size);
  const view = new DataView(packet.buffer);
  let at = 0;
  for (const command of commands) {
    view.setUint32(at, command.request, true);
    view.setUint32(at + 4, command.bytes.length, true);
    packet.set(command.bytes, at + 8);
    at += 8 + command.bytes.length;
  }
  return packet;
}

/** @param {Uint8Array} packet bounded batch @returns {ConsoleCommand[] | null} whole envelope, never a prefix */
export function decodeConsoleBatch(packet) {
  if (packet.length > CONSOLE_BATCH_BYTES) return null;
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  /** @type {ConsoleCommand[]} */
  const commands = [];
  for (let at = 0; at < packet.length;) {
    if (packet.length - at < 8) return null;
    const request = view.getUint32(at, true);
    const length = view.getUint32(at + 4, true);
    if (!isConsoleMutation(request) || length > packet.length - at - 8) return null;
    commands.push({ request, bytes: packet.slice(at + 8, at + 8 + length) });
    at += 8 + length;
  }
  return commands;
}
