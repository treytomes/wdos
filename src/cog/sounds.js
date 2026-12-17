/** Bundled data assets, never boot code. The same inventory serves every host. */
export const COG_SOUNDS = Object.freeze([
  'assets/sounds/brick.sfx',
  'assets/sounds/build.sfx',
  'assets/sounds/capture.sfx',
  'assets/sounds/crash.sfx',
  'assets/sounds/game-over.sfx',
  'assets/sounds/level-up.sfx',
  'assets/sounds/line-clear.sfx',
  'assets/sounds/lock.sfx',
  'assets/sounds/paddle.sfx',
  'assets/sounds/pickup.sfx',
  'assets/sounds/power-on.sfx',
  'assets/sounds/rotate.sfx',
  'assets/sounds/score.sfx',
  'assets/sounds/victory.sfx',
  'assets/sounds/wall.sfx',
]);

/** @param {string} path repository asset path @returns {string} virtual path */
export function soundPath(path) {
  return `/usr/sounds/${path.slice(path.lastIndexOf('/') + 1)}`;
}
