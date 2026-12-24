/** Optional system utility files: seeded as data, never loaded by system boot. */
export const COG_UTILITIES = Object.freeze([
  'usr/util/bfxr/init.lisp',
  'usr/util/bfxr/bfxr-core.lisp',
  'usr/util/bfxr/sfx.lisp',
  'usr/util/bfxr/support/math.lisp',
  'usr/util/bfxr/support/grid.lisp',
  'usr/util/bfxr/support/ui.lisp',
  'usr/util/bfxr/support/controls.lisp',
  'usr/util/bfxr/support/console.lisp',
  'usr/util/bfxr/README.md',
  'usr/util/edit/init.lisp',
  'usr/util/edit/help.lisp',
  'usr/util/edit/app/application.lisp',
  'usr/util/edit/app/chrome.lisp',
  'usr/util/edit/app/editing.lisp',
  'usr/util/edit/app/files.lisp',
  'usr/util/edit/app/search.lisp',
  'usr/util/edit/app/workspace.lisp',
  'usr/util/edit/model/document.lisp',
  'usr/util/edit/model/search.lisp',
  'usr/util/edit/model/workspace.lisp',
  'usr/util/edit/README.md',
]);

/** @param {string} path repository utility path @returns {string} virtual path */
export function utilityPath(path) { return `/${path}`; }
