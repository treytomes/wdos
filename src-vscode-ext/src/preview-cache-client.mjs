import { createPreviewPngCodec, PREVIEW_PNG_BYTES } from './preview-cache-codec.mjs';
// Browser-side trusted adapter. Only the extension chooses the native store.
export class PreviewCacheClient {
  constructor({ request, directory, current = () => true }) {
    this.request = request; this.directory = directory; this.current = current;
    this.lease = null;
  }
  cachePath(path) {
    const relative = path.startsWith('/') ? path.slice(1) : path;
    return relative.startsWith(this.directory + '/') &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.png$/.test(relative.slice(this.directory.length + 1));
  }
  async metadata(action, path) { return (await this.request({ action, path })).result; }
  async refuse(path) {
    if (this.current() && this.cachePath(path)) {
      try { await this.request({ action: 'refuse', path: path.replace(/^\//, '') }); }
      catch { /* revocation/transport refusal cannot confer write authority */ }
    }
  }
  async acquire(op, path) {
    if (!this.current()) throw new Error('Preview PNG generation revoked');
    const grant = await this.request({ action: 'acquire', operation: op === 207 ? 'read' : 'write', path });
    if (typeof grant.token !== 'string' || typeof grant.ack !== 'string') throw new Error('Invalid PNG grant');
    const lease = { token: grant.token, ack: grant.ack, path, operation: op === 207 ? 'read' : 'write',
      managed: false, closed: false, busy: false, finished: false, cancelled: false,
      live: () => this.current() && !lease.finished && !lease.cancelled,
      cancel: async () => {
        lease.cancelled = true;
        if (this.current()) await this.request({ action: 'cancel', token: lease.token });
      },
      stage: async size => { lease.managed = await this.exchange(lease, 'stage', { size }); },
      publish: async () => {
        if (lease.managed) {
          if (!lease.closed) {
            await this.refuse(lease.path.slice(6)); throw new Error('PNG stage is not closed');
          }
          await this.exchange(lease, 'publish');
        }
      },
      finish: async () => {
        if (lease.finished) return;
        // A destroyed document cannot issue any more operations. Its trusted
        // controller separately drains the old generation in the manager.
        if (this.current()) await this.exchange(lease, 'finish');
        lease.finished = true;
        if (this.lease === lease) this.lease = null;
      },
    };
    return lease;
  }
  async exchange(lease, action, body = {}) {
    if (lease.busy || lease.finished) {
      await this.refuse(lease.path.slice(6)); throw new Error('PNG byte request outstanding');
    }
    lease.busy = true;
    try {
      const reply = await this.request({ action, token: lease.token, ack: lease.ack, ...body });
      if (typeof reply.ack !== 'string') throw new Error('Invalid PNG acknowledgement');
      lease.ack = reply.ack; return reply.result;
    } finally { lease.busy = false; }
  }
  policy() {
    return { encodedLimit: PREVIEW_PNG_BYTES, acquire: async (op, path) => {
      const lease = await this.acquire(op, path);
      this.lease = lease; return lease;
    } };
  }
  codec() { return createPreviewPngCodec(); }
  async read(path) {
    const absolute = '/home/' + (path.startsWith('/') ? path.slice(1) : path);
    const parent = this.lease;
    const borrowed = parent?.path === absolute && parent.operation === 'read' && parent.live();
    const lease = borrowed ? parent : await this.acquire(207, absolute);
    try {
      const size = await this.exchange(lease, 'read-begin');
      if (!Number.isSafeInteger(size) || size < 1 || size > PREVIEW_PNG_BYTES) throw new Error('PNG payload size refused');
      const data = new Uint8Array(size);
      for (let offset = 0; offset < size;) {
        const bytes = await this.exchange(lease, 'read-chunk', { offset, count: Math.min(65536, size - offset) });
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 65536 ||
            bytes.length > size - offset) throw new Error('PNG chunk refused');
        data.set(bytes, offset); offset += bytes.length;
      }
      await this.exchange(lease, 'read-end');
      return { data, lease, owned: !borrowed };
    } catch (error) { if (!borrowed) await lease.finish(); throw error; }
  }
}

// Subclass the CURRENT runtime's provider, preserving its class identity and
// generic directory/source semantics. Private file handles never buffer writes.
export function cacheHomeProvider(HostProvider, STATUS, OPEN, SEEK, client, sourceBridge) {
  const bridge = { ...sourceBridge,
    async *listPages(path) {
      const answer = await client.metadata('listing', path);
      if (answer.kind) throw { kind: answer.kind };
      yield* answer.pages;
    },
    stat: path => client.metadata('stat', path), list: path => client.metadata('list', path),
    mkdir: path => client.metadata('mkdir', path), remove: path => client.metadata('remove', path) };
  return new class extends HostProvider {
    #handles = new Map();
    #next = 0x40000000;
    get openHandles() { return super.openHandles + this.#handles.size; }
    async open(path, flags = OPEN.read) {
      const absolute = '/home/' + path.replace(/^\//, '');
      const parentRead = client.lease?.live() && client.lease.operation === 'read' &&
        client.lease.path === absolute;
      // Keep ordinary source imports unchanged. Only an already-admitted PNG
      // parent bypasses whole-file source JSON/base64 transport.
      if (!client.cachePath(path) && !parentRead)
        return flags & OPEN.write ? STATUS.readOnly : super.open(path, flags);
      if (this.openHandles >= 128) { await client.refuse(path); return STATUS.noSpace; }
      try {
        const writing = !!(flags & OPEN.write);
        let record;
        if (writing) {
          const lease = client.lease;
          const absolute = '/home/' + path.replace(/^\//, '');
          if (!lease?.live() || lease.path !== absolute || lease.operation !== 'write' ||
              !lease.managed || flags !== (OPEN.write | OPEN.create | OPEN.truncate)) {
            await client.refuse(path); return STATUS.invalid;
          }
          record = { lease, owned: false, data: null, offset: 0, writing: true };
        } else {
          record = { ...await client.read(path), offset: 0, writing: false };
        }
        const fd = this.#next++; this.#handles.set(fd, record); return fd;
      } catch { return STATUS.invalid; }
    }
    async close(fd) {
      const record = this.#handles.get(fd);
      if (!record) return super.close(fd);
      try {
        if (record.owned) await record.lease.finish();
        if (record.writing) record.lease.closed = true;
        record.data = null; this.#handles.delete(fd); return STATUS.ok;
      } catch { return STATUS.invalid; }
    }
    discard(fd) {
      const record = this.#handles.get(fd);
      if (!record) return super.discard(fd);
      record.data = null; this.#handles.delete(fd);
      if (record.owned) void record.lease.finish().catch(() => {});
      return STATUS.ok;
    }
    read(fd, buffer) {
      const record = this.#handles.get(fd);
      if (!record) return super.read(fd, buffer);
      if (record.writing || !record.data || !record.lease.live()) {
        void client.refuse(record.lease.path.slice(6)); return STATUS.invalid;
      }
      const count = Math.min(buffer.length, Math.max(0, record.data.length - record.offset));
      buffer.set(record.data.subarray(record.offset, record.offset + count));
      record.offset += count; return count;
    }
    async write(fd, bytes) {
      const record = this.#handles.get(fd);
      if (!record) return super.write(fd, bytes);
      if (!record.writing || !record.lease.live() || bytes.length > 65536) {
        await client.refuse(record.lease.path.slice(6)); return STATUS.invalid;
      }
      try {
        const count = await client.exchange(record.lease, 'append', { offset: record.offset, bytes });
        if (count !== bytes.length) return STATUS.invalid;
        record.offset += count; return count;
      } catch { return STATUS.invalid; }
    }
    seek(fd, offset, whence = SEEK.start) {
      const record = this.#handles.get(fd);
      if (!record) return super.seek(fd, offset, whence);
      if (!Number.isSafeInteger(offset)) {
        void client.refuse(record.lease.path.slice(6)); return STATUS.invalid;
      }
      const base = whence === SEEK.start ? 0 : whence === SEEK.current ? record.offset :
        whence === SEEK.end && record.data ? record.data.length : NaN;
      const next = base + offset;
      if (!Number.isSafeInteger(next) || next < 0 || record.writing && next !== record.offset) {
        void client.refuse(record.lease.path.slice(6)); return STATUS.invalid;
      }
      record.offset = next; return next;
    }
  }(bridge);
}
