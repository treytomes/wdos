// Bound ephemeral host-side files independently of the worker's heap.
import { MemoryProvider } from '../fs/providers/memory.js';
import { STATUS } from '../fs/status.js';
export class TemporaryMemory extends MemoryProvider {
  usage() {
    /** @type {import('../fs/providers/memory.js').FsNode[]} */
    const pending = [this.root]; let bytes = 0, nodes = 0;
    while (pending.length) {
      const node = pending.pop(); if (!node) break; nodes++;
      if (node.kind === 'file') bytes += node.data.length;
      else pending.push(...node.children.values());
    }
    return { bytes, nodes };
  }
  open(/** @type {string} */ path, flags = 1) {
    if (this.openHandles >= 128 || (flags & 4) && this.usage().nodes >= 4096) return STATUS.noSpace;
    return super.open(path, flags);
  }
  mkdir(/** @type {string} */ path) {
    if (this.usage().nodes >= 4096) return STATUS.noSpace;
    return super.mkdir(path);
  }
  write(/** @type {number} */ handle, /** @type {Uint8Array} */ bytes) {
    const open = this._handles.get(handle);
    if (open?.node.kind === 'file') {
      const size = Math.max(open.node.data.length, open.offset + bytes.length);
      if (size > 4 * 1024 * 1024 || this.usage().bytes - open.node.data.length + size > 8 * 1024 * 1024)
        return STATUS.noSpace;
    }
    return super.write(handle, bytes);
  }
}
