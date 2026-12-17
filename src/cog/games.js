/** Optional console games: read-only data, never loaded by system boot. */
export const COG_GAMES = Object.freeze([
  'usr/games/README.md',
  'usr/games/common/init.lisp',
  'usr/games/common/math.lisp',
  'usr/games/common/grid.lisp',
  'usr/games/common/physics.lisp',
  'usr/games/common/controls.lisp',
  'usr/games/common/console.lisp',
  'usr/games/common/ui.lisp',
  'usr/games/common/sound.lisp',
  'usr/games/common/README.md',
  'usr/games/breakout/init.lisp',
  'usr/games/breakout/README.md',
  'usr/games/jezzball/init.lisp',
  'usr/games/jezzball/jezzball-core.lisp',
  'usr/games/jezzball/README.md',
  'usr/games/nibbles/init.lisp',
  'usr/games/nibbles/nibbles-core.lisp',
  'usr/games/nibbles/README.md',
  'usr/games/pong/init.lisp',
  'usr/games/pong/pong.lisp',
  'usr/games/pong/README.md',
  'usr/games/tetris/init.lisp',
  'usr/games/tetris/tetris-core.lisp',
  'usr/games/tetris/README.md',
]);

/** @param {string} path repository game path @returns {string} virtual path */
export function gamePath(path) { return `/${path}`; }
