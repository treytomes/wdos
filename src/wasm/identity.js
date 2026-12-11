/**
 * The host's `identity` import (docs/runtime.md, "Images"): a number for each
 * object the runtime hands it, in the order it first saw them, as an
 * address-based `eq` table would give. WebAssembly has no address to read for a
 * struct, so the host keeps the table, where a reference has an identity a
 * `Map` can key on.
 *
 * The runtime's image writer asks for an object's number before it writes the
 * object: -1 says this is the first time, and the object takes the next
 * number; anything else is the number it took. A null clears the table, so
 * nothing is held past one image.
 */

/**
 * @returns {(object: unknown) => number} a fresh identity
 */
export function createIdentity() {
  /** @type {Map<unknown, number>} */
  const numbers = new Map();
  return (object) => {
    if (object === null) {
      numbers.clear();
      return 0;
    }
    const number = numbers.get(object);
    if (number !== undefined) return number;
    numbers.set(object, numbers.size);
    return -1;
  };
}
