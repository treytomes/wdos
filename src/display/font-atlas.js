import { decodePng } from '../os/png.js';

/**
 * Loading the CP437 glyph atlas.
 *
 * The atlas PNG is generated from the vendored glyph sheet
 * (`assets/fonts/oem437_12.png`) by `npm run atlas` and
 * rebuilt by CI, so it is not committed; the descriptor is. The loader takes
 * both URLs, which makes it usable from the site, from a bundler and from a
 * test with a stubbed fetch/decode.
 */

/**
 * How many CP437 glyphs the atlas must hold.
 *
 * @type {number}
 */
export const GLYPH_COUNT = 256;

/**
 * Where the committed descriptor lives, relative to this module.
 *
 * @type {URL}
 */
export const DEFAULT_DESCRIPTOR_URL = new URL(
  '../../assets/fonts/cp437-8x12.atlas.json',
  import.meta.url,
);

/**
 * Where the generated atlas image lives, relative to this module.
 *
 * @type {URL}
 */
export const DEFAULT_IMAGE_URL = new URL(
  '../../assets/fonts/cp437-8x12.atlas.png',
  import.meta.url,
);

/**
 * The committed descriptor (`assets/fonts/cp437-8x12.atlas.json`), as written
 * by `npm run atlas`.
 *
 * @typedef {object} AtlasDescriptor
 * @property {{ width: number, height: number }} glyph - the size of one glyph cell
 * @property {{ columns: number, rows: number, width?: number, height?: number }} atlas - the sheet's grid, plus its pixel size when it differs from the grid
 * @property {string} [pixelsSha256] - checksum of the sheet's pixel buffer the atlas was built from
 */

/**
 * The atlas record the text display renders from.
 *
 * @typedef {object} FontAtlas
 * @property {CanvasImageSource} image - the decoded atlas sheet
 * @property {number} cellWidth - glyph cell width in the sheet, in pixels
 * @property {number} cellHeight - glyph cell height in the sheet, in pixels
 * @property {number} columns - glyph cells across the sheet
 * @property {number} rows - glyph cells down the sheet
 * @property {number} width - sheet width in pixels
 * @property {number} height - sheet height in pixels
 * @property {string | null} [pixelsSha256] - checksum of the source pixels, when the descriptor has one
 * @property {{width:number,height:number,data:Uint8ClampedArray}} [pixels] trusted portable CP437 source, never a VM handle
 */

/**
 * Check a descriptor field is a positive integer.
 *
 * @param {unknown} value - the field as written
 * @param {string} label - name used in the error message
 * @returns {number} the value, as an integer
 * @throws {Error} when it is not a positive integer
 */
function positiveInteger(value, label) {
  const size = Number(value);
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`font atlas: ${label} must be a positive integer, got ${String(value)}`);
  }
  return size;
}

/**
 * Turn the committed descriptor plus a decoded image into the atlas record the
 * text display renders from.
 *
 * The descriptor is data from the repository, so every field it supplies is
 * checked here rather than trusted: a bad grid or a sheet too small for all
 * 256 glyphs fails at load time, not at draw time.
 *
 * @param {AtlasDescriptor | null | undefined} descriptor - the parsed JSON descriptor
 * @param {CanvasImageSource | null} image - the decoded atlas sheet
 * @returns {FontAtlas} the atlas the text layer draws from
 * @throws {Error} when the image is missing, the descriptor lacks its glyph or
 *   atlas section, a size is not a positive integer, or the grid cannot hold
 *   every glyph
 */
export function atlasFromDescriptor(descriptor, image) {
  if (!image) throw new Error('font atlas: a decoded atlas image is required');

  const glyph = descriptor?.glyph;
  const cells = descriptor?.atlas;
  if (!glyph || !cells) {
    throw new Error('font atlas: descriptor is missing its "glyph" or "atlas" section');
  }

  const cellWidth = positiveInteger(glyph.width, 'glyph.width');
  const cellHeight = positiveInteger(glyph.height, 'glyph.height');
  const columns = positiveInteger(cells.columns, 'atlas.columns');
  const rows = positiveInteger(cells.rows, 'atlas.rows');

  if (columns * rows < GLYPH_COUNT) {
    throw new Error(
      `font atlas: ${columns}x${rows} cells cannot hold ${GLYPH_COUNT} glyphs`,
    );
  }

  return {
    image,
    cellWidth,
    cellHeight,
    columns,
    rows,
    width: cells.width ?? columns * cellWidth,
    height: cells.height ?? rows * cellHeight,
    pixelsSha256: descriptor.pixelsSha256 ?? null,
  };
}

/**
 * Decode PNG bytes with whatever the host offers.
 *
 * @param {Uint8Array} bytes - the atlas PNG
 * @returns {Promise<ImageBitmap>} the decoded sheet
 * @throws {Error} when the host has no image decoder
 */
async function defaultDecode(bytes) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(new Blob([bytes.slice()], { type: 'image/png' }));
  }
  throw new Error('font atlas: no image decoder is available; pass decode()');
}

/**
 * Fetch a URL and fail loudly on a non-2xx response.
 *
 * @param {typeof fetch} fetchImpl - the fetch to use
 * @param {URL | string} url - what to load
 * @returns {Promise<Response>} the response, known to be ok
 * @throws {Error} when the request fails or answers with an error status
 */
async function fetchOk(fetchImpl, url) {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`font atlas: could not load ${String(url)} (HTTP ${response.status})`);
  }
  return response;
}

/**
 * Load the descriptor and the image, and build the atlas. Both URLs default to
 * the assets beside this module, so the site calls it with no arguments; a
 * test can pass its own fetch and decode.
 *
 * @param {object} [options] - overrides, mainly for tests and bundlers
 * @param {URL | string} [options.descriptorUrl=DEFAULT_DESCRIPTOR_URL] - the descriptor JSON
 * @param {URL | string} [options.imageUrl=DEFAULT_IMAGE_URL] - the atlas PNG
 * @param {typeof fetch} [options.fetch=globalThis.fetch] - the fetch to use
 * @param {(bytes: Uint8Array) => Promise<CanvasImageSource>} [options.decode=defaultDecode] - how to decode the PNG
 * @returns {Promise<FontAtlas>} the atlas the text layer draws from
 * @throws {Error} when fetch is unavailable or either asset cannot be loaded
 */
export async function loadFontAtlas({
  descriptorUrl = DEFAULT_DESCRIPTOR_URL,
  imageUrl = DEFAULT_IMAGE_URL,
  fetch: fetchImpl = globalThis.fetch,
  decode = defaultDecode,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('font atlas: fetch is unavailable');
  }

  const descriptor = await (await fetchOk(fetchImpl, descriptorUrl)).json();
  const bytes = new Uint8Array(await (await fetchOk(fetchImpl, imageUrl)).arrayBuffer());
  const image = await decode(bytes);

  const atlas=atlasFromDescriptor(descriptor, image);
  // CPU availability is additive: a legacy/custom native-only decoder still
  // boots normally, but cannot claim portable text capture.
  try {
    if(atlas.cellWidth===8&&atlas.cellHeight===12&&atlas.width*atlas.height<=65536){
      const pixels=await decodePng(bytes);
      if(pixels.width===atlas.width&&pixels.height===atlas.height)atlas.pixels=pixels;
    }
  } catch { /* capture explicitly refuses absent CPU font data */ }
  return atlas;
}
