/**
 * Loading the CP437 glyph atlas.
 *
 * The atlas PNG is generated from the vendored BDF by `npm run atlas` and
 * rebuilt by CI, so it is not committed; the descriptor is. The loader takes
 * both URLs, which makes it usable from the site, from a bundler and from a
 * test with a stubbed fetch/decode.
 */

export const GLYPH_COUNT = 256;

export const DEFAULT_DESCRIPTOR_URL = new URL(
  '../../assets/fonts/cp437-8x12.atlas.json',
  import.meta.url,
);

export const DEFAULT_IMAGE_URL = new URL(
  '../../assets/fonts/cp437-8x12.atlas.png',
  import.meta.url,
);

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`font atlas: ${label} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

/**
 * Turn the committed descriptor plus a decoded image into the atlas record the
 * text display renders from.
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

async function defaultDecode(bytes) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  }
  throw new Error('font atlas: no image decoder is available; pass decode()');
}

async function fetchOk(fetchImpl, url) {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`font atlas: could not load ${String(url)} (HTTP ${response.status})`);
  }
  return response;
}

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

  return atlasFromDescriptor(descriptor, image);
}
