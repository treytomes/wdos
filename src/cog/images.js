/** Bundled SVG images, never boot code. The same inventory serves every host, as COG_SOUNDS does. */
export const COG_IMAGES = Object.freeze([
  'assets/images/jrpg-tiles.svg',
  'assets/images/slime-walk.svg',
]);

/** @param {string} path repository asset path @returns {string} virtual path */
export function imagePath(path) {
  return `/usr/images/${path.slice(path.lastIndexOf('/') + 1)}`;
}
