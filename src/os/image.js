/**
 * Save and load a machine's session as an image.
 *
 * An image is the session's heap and the words that index it, the directory its
 * file calls resolve against, the scripts it loaded, and the files it wrote into
 * the tree. The kernel writes the session part above its heap's limit
 * (`IMAGE_STAGE` in `kernel/src/lib.rs`) and this module carries the bytes; the
 * files follow it as a section `src/os/image-files.js` builds from what the
 * machine wrote. The screen and the open handles are not in an image, so it fits
 * a window of another size and a file a program had open is not open in the
 * machine that loads it.
 *
 * An image is loaded into a fresh machine whose boot ran the same way: its own
 * allocations are the addresses the image's bytes expect. That is why loading is
 * a boot followed by a load, not a load into a session that has been used.
 *
 * `loadImage` is that raw load, of the session part only. `restoreImage` is the
 * one a person's action should use: the image's files go back into the tree, then
 * the kernel starts the session over for the image and puts its scripts back,
 * exactly as the prompt's `restore <path>` does.
 */

import { IMAGE_FILES_ROOM, leftOutFiles } from './image-files.js';

/** Where the kernel stages an image: `IMAGE_STAGE` in `kernel/src/lib.rs`. */
export const IMAGE_STAGE = 0x01000000;

/**
 * Take an image of a machine's session.
 *
 * The session part comes from the kernel and the files from the host, which is
 * where the machine's writes are recorded: a file that cannot be read when the
 * image is taken is left out rather than carried empty, and a file the section's
 * room cannot hold is left out and counted, so a session that wrote more than an
 * image carries still gets an image.
 *
 * @param {import('./index.js').Machine} machine the machine to image
 * @param {string | null} [except] a path to leave out, such as the image's own file
 * @param {{ dropped: number } | null} [report] filled with how many files the
 *   section had no room for, for a caller that says so
 * @returns {Promise<Uint8Array>} the image, a plain byte string a file or a store can hold
 * @throws {Error} when the session cannot be imaged, saying why
 */
export async function saveImage(machine, except = null, report = null) {
  const image = machine.kernel.image ?? null;
  if (image === null) throw new Error('this kernel cannot carry an image');

  const need = image.need();
  if (need < 0) throw new Error(`this session cannot be imaged: ${need}`);
  const written = image.save();
  if (written < 0) throw new Error(`this session cannot be imaged: ${written}`);
  if (written !== need) {
    throw new Error(`the image is ${written} bytes, not the ${need} the kernel said`);
  }

  const session = machine.memory.readBytes(IMAGE_STAGE, written);
  const files = await machine.host.imageFiles(except, IMAGE_FILES_ROOM);
  if (report !== null) report.dropped = leftOutFiles(files);
  if (files.length === 0) return session;

  const bytes = new Uint8Array(written + files.length);
  bytes.set(session, 0);
  bytes.set(files, written);
  return bytes;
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
 * the image's files go back into the tree, the session starts over, the image's
 * scripts go back into the tree, and the console says what happened.
 *
 * This is the call a page's control wants. `loadImage` is the raw load, and it
 * needs a machine whose session is still the one its boot made; a session a person
 * has typed at has its buffers somewhere else.
 *
 * The files are the page's to put back here, because a caller outside the kernel
 * cannot wait for a store that answers late: the kernel's own `restore` word asks
 * it to do the same thing, one call at a time.
 *
 * @param {import('./index.js').Machine} machine the machine to restore into
 * @param {Uint8Array | ArrayLike<number>} bytes the image
 * @returns {Promise<void>} resolves once the session is the image's again
 * @throws {Error} when the kernel cannot restore an image itself, or refuses this one
 */
export async function restoreImage(machine, bytes) {
  const image = machine.kernel.image ?? null;
  if (image === null) throw new Error('this kernel cannot carry an image');
  if (image.resume === undefined || image.session === undefined) {
    throw new Error('this kernel cannot put an image back by itself');
  }

  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  const end = IMAGE_STAGE + data.length;
  while (machine.memory.byteLength < end) machine.memory.grow(1);
  machine.memory.writeBytes(IMAGE_STAGE, data);

  const session = image.session(data.length);
  if (session < 0) throw new Error(`the kernel refused the image: ${session}`);
  if (session < data.length) {
    const status = await machine.host.imageApply(data.subarray(session));
    if (status < 0) throw new Error(`the image's files could not be put back: ${status}`);
  }

  const status = image.resume(session);
  if (status !== 0) throw new Error(`the kernel refused the image: ${status}`);
}
