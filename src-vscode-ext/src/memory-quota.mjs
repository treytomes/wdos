// Bound the host-side memory filesystem as well as the Wasm worker's heap.
// The shared budget covers all writable memory mounts in one session.
export function quotaMemory(MemoryProvider, budget, noSpace, fileLimit) {
  class QuotaMemory extends MemoryProvider {
    usage() {
      const pending = [this.root]; let bytes = 0, nodes = 0;
      while (pending.length) {
        const node = pending.pop(); nodes++;
        if (node.kind === 'file') bytes += node.data.length;
        else pending.push(...node.children.values());
      }
      return { bytes, nodes };
    }
    open(path, flags = 1) {
      if (this.openHandles >= 128 || (flags & 4) && budget.providers.reduce((sum, provider) => sum + provider.usage().nodes, 0) >= 4096)
        return noSpace;
      return super.open(path, flags);
    }
    mkdir(path) {
      if (budget.providers.reduce((sum, provider) => sum + provider.usage().nodes, 0) >= 4096) return noSpace;
      return super.mkdir(path);
    }
    write(handle, bytes) {
      const open = this._handles.get(handle);
      if (open?.node.kind === 'file') {
        const size = Math.max(open.node.data.length, open.offset + bytes.length);
        const used = budget.providers.reduce((sum, provider) => sum + provider.usage().bytes, 0);
        if (size > fileLimit || used - open.node.data.length + size > budget.bytes) return noSpace;
      }
      return super.write(handle, bytes);
    }
  }
  const provider = new QuotaMemory();
  budget.providers.push(provider);
  return provider;
}
