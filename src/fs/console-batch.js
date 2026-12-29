/** Private default-console codec. Dispatcher/VM transport stay native. */
import { CONSOLE_CONTROL, isConsoleQuery } from './control.js';
import * as codec from '../host/console-batch.js';

export const CONSOLE_BATCH_BYTES = codec.CONSOLE_BATCH_BYTES;
/** @typedef {{ request: number, bytes: Uint8Array }} ConsoleCommand */

/** @param {number} request @returns {boolean} a batchable mutation */
export function isConsoleMutation(request) {
  return codec.isConsoleMutation(request, CONSOLE_CONTROL, isConsoleQuery);
}
/** @param {Uint8Array} packet @returns {ConsoleCommand | null} validated envelope */
export function decodeConsoleDeferred(packet) {
  return codec.decodeConsoleDeferred(packet, CONSOLE_CONTROL, isConsoleQuery);
}
/** @param {ConsoleCommand[]} commands @returns {Uint8Array} fixed little-endian envelopes */
export const encodeConsoleBatch = /** @type {(commands:ConsoleCommand[])=>Uint8Array} */(codec.encodeConsoleBatch);
/** @param {Uint8Array} packet @returns {ConsoleCommand[] | null} whole envelope, never a prefix */
export function decodeConsoleBatch(packet) {
  return codec.decodeConsoleBatch(packet, CONSOLE_CONTROL, isConsoleQuery);
}
