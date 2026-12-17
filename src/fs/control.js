/** Terminal control request numbers. Payloads/replies use the caller's buffer. */
export const CONSOLE_CONTROL = Object.freeze({
  /** No payload, no reply. Clear text and move the caret home. */
  clear: 0,
  getSize: 1,
  getPosition: 2,
  setPosition: 3,
  getColors: 4,
  setColors: 5,
  getInverse: 6,
  setInverse: 7,
  getCursorVisible: 8,
  setCursorVisible: 9,
  getCursorBlink: 10,
  setCursorBlink: 11,
  getState: 12,
  setState: 13,
  getTabWidth: 14,
  clearRegion: 15,
  scroll: 16,
  writeAt: 17,
  getCell: 18,
  setCell: 19,
  batch: 20,
  flush: 21,
  defer: 22,
  getInputMode: 23,
  setInputMode: 24,
  readEvent: 25,
  keyDown: 26,
  inputCapabilities: 27,
  getInputSubscription: 28,
  setInputSubscription: 29,
  readInputEvent: 30,
  positionToConsoleCell: 31,
  setInputTextCaret: 32,
  setInputTextContext: 33,
  reserveTop: 34,
  releaseTop: 35,
  getReservedTop: 36,
  saveScreen: 37,
  restoreScreen: 38,
});

/** @param {number} request operation @returns {boolean} whether it only queries state */
export function isConsoleQuery(request) {
  // reserveTop returns a receipt, but it MUTATES state and needs a writer.
  return [1, 2, 4, 6, 8, 10, 12, 14, 18, 23, 25, 26, 27, 28, 30, 31, 36].includes(request);
}
