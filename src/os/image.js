/**
 * Save and load a machine's session as an image.
 *
 * An image is the session's heap and the words that index it, plus the directory
 * its file calls resolve against. The kernel writes it above its heap's limit
 * (`IMAGE_STAGE` in `kernel/src/lib.rs`) and this module carries the bytes; the
 * screen and the open handles are not in it, so an image fits a window of another
 * size and a file a program had open is not open in the machine that loads it.
 *
 * An image is loaded into a fresh machine whose boot ran the same way: its own
 * allocations are the addresses the image's bytes expect. That is why loading is
 * a boot followed by a load, not a load into a session that has been used.
 *
 * `loadImage` is that raw load. `restoreImage` is the one a person's action should
 * use: the kernel starts the session over for the image and puts its scripts back,
 * exactly as the prompt's `restore <path>` does.
 */

/** Where the kernel stages an image: `IMAGE_STAGE` in `kernel/src/lib.rs`. */
export const IMAGE_STAGE = 0x01000000;

/**
 * Take an image of a machine's session.
 *
 * @param {import('./index.js').Machine} machine the machine to image
 * @returns {Uint8Array} the image, a plain byte string a file or a store can hold
 * @throws {Error} when the session cannot be imaged, saying why
 */
export function saveImage(machine) {
  const image = machine.kernel.image ?? null;
  if (image === null) throw new Error('this kernel cannot carry an image');

  const need = image.need();
  if (need < 0) throw new Error(`this session cannot be imaged: ${need}`);
  const written = image.save();
  if (written < 0) throw new Error(`this session cannot be imaged: ${written}`);
  if (written !== need) {
    throw new Error(`the image is ${written} bytes, not the ${need} the kernel said`);
  }
  return machine.memory.readBytes(IMAGE_STAGE, written);
}

/**
 * Load an image into a fresh machine at its prompt.
 *
 * @param {import('./index.js').Machine} machine a freshly booted machine
 * @param {Uint8Array | ArrayLike<number>} bytes the image
 * @returns {void}
 * @throws {Error} when the image is not one this kernel can load, saying why
 */
export function loadImage(machine, bytes) {
  const image = machine.kernel.image ?? null;
  if (image === null) throw new Error('this kernel cannot carry an image');

  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  const end = IMAGE_STAGE + data.length;
  while (machine.memory.byteLength < end) machine.memory.grow(1);
  machine.memory.writeBytes(IMAGE_STAGE, data);

  const status = image.load(data.length);
  if (status !== 0) throw new Error(`the kernel refused the image: ${status}`);
}

/**
 * Restore an image into a machine's prompt, as the prompt's `restore <path>` does:
 * the session starts over, the image's scripts go back into the tree, and the
 * console says what happened.
 *
 * This is the call a page's control wants. `loadImage` is the raw load, and it
 * needs a machine whose session is still the one its boot made; a session a person
 * has typed at has its buffers somewhere else.
 *
 * @param {import('./index.js').Machine} machine the machine to restore into
 * @param {Uint8Array | ArrayLike<number>} bytes the image
 * @returns {void}
 * @throws {Error} when the kernel cannot restore an image itself, or refuses this one
 */
export function restoreImage(machine, bytes) {
  const image = machine.kernel.image ?? null;
  if (image === null) throw new Error('this kernel cannot carry an image');
  if (image.resume === undefined) {
    throw new Error('this kernel cannot put an image back by itself');
  }

  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  const end = IMAGE_STAGE + data.length;
  while (machine.memory.byteLength < end) machine.memory.grow(1);
  machine.memory.writeBytes(IMAGE_STAGE, data);

  const status = image.resume(data.length);
  if (status !== 0) throw new Error(`the kernel refused the image: ${status}`);
}
