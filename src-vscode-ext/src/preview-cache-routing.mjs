// Host-owned routing; source writes are never an optional fallback.
import { listingPages } from '../../src/fs/listing.js';
import configurationModule from './preview-cache-config.js';
const { cacheConfiguration, cacheName } = configurationModule;
const order = (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
function canonical(path) {
  if (typeof path !== 'string' || path.startsWith('/') || /[\\\p{Cc}]/u.test(path) ||
      [...path].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff) ||
      path && path.split('/').some(c => !c || c === '.' || c === '..'))
    throw new Error('Preview path must be canonical and relative');
  return path;
}
export class PreviewCacheRouting {
  constructor({ store, context, configuration, sourceBridge }) {
    this.source = sourceBridge; this.store = store; this.context = context;
    this.configuration = cacheConfiguration(configuration);
  }
  #route(path) {
    canonical(path);
    const directory = this.configuration?.directory;
    if (!directory || !this.store.status(this.context).enabled) return { kind: 'source' };
    if (path === directory) return { kind: 'directory' };
    if (!path || directory.startsWith(path + '/'))
      return { kind: 'ancestor', child: directory.slice(path ? path.length + 1 : 0).split('/')[0] };
    if (path.startsWith(directory + '/')) {
      const name = path.slice(directory.length + 1);
      try { cacheName(name); } catch { throw new Error('Cache path must name a canonical direct-child PNG'); }
      return { kind: 'file', name };
    }
    return { kind: 'source' };
  }
  async stat(path) {
    const route = this.#route(path);
    if (route.kind === 'directory') return { kind: 'dir', size: 0, readonly: false };
    if (route.kind === 'file') {
      const value = await this.store.stat(this.context, route.name);
      if (!value) throw Object.assign(new Error('Preview cache file not found'), { code: 'ENOENT' });
      return value;
    }
    if (route.kind === 'ancestor') {
      try {
        const value = await this.source.stat(path);
        if (value.kind !== 'dir') throw new Error('Cache ancestor is not a directory');
        return { ...value, readonly: true };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { kind: 'dir', size: 0, readonly: true };
      }
    }
    return this.source.stat(path);
  }
  async listing(path) {
    try {
      const values = await this.list(path, true);
      const rows = values.map(e => (e.kind === 'dir' ? 'd' : e.kind === 'file' ? 'f' : 'x') + e.name);
      return { pages: listingPages(rows) };
    } catch (error) {
      if (error.code === 'ENOTDIR') return { kind: 'not-a-directory' };
      if (error.code === 'ENOENT') return { kind: 'not-found' };
      throw error;
    }
  }
  async list(path, metadataOnly = false) {
    const route = this.#route(path);
    if (route.kind === 'directory') return this.store.list(this.context);
    if (route.kind === 'file') {
      if (metadataOnly) {
        const present = (await this.store.list(this.context)).some(entry => entry.name === route.name);
        throw Object.assign(new Error('Not a directory'), { code: present ? 'ENOTDIR' : 'ENOENT' });
      }
      throw new Error('Cache file is not a directory');
    }
    let values;
    try {
      if (!metadataOnly) values = await this.source.list(path);
      else {
        values = [];
        for await (const page of this.source.listPages(path)) {
          for (const row of page) values.push({name: row.slice(1), kind: row[0] === 'd' ? 'dir' : row[0] === 'f' ? 'file' : 'other'});
          if (values.length > 4096) throw new Error('Preview listing limit');
        }
      }
    }
    catch (error) {
      if (route.kind !== 'ancestor' || error.code !== 'ENOENT') throw error;
      values = [];
    }
    if (values.length > 4096) throw new Error('Preview directory exceeds 4096 entries');
    const names = new Map(values.map(v => [v.name, { name: v.name, kind: v.kind }]));
    if (route.kind === 'ancestor') {
      if (names.has(route.child) && names.get(route.child).kind !== 'dir')
        throw new Error('Cache ancestor is not a directory');
      names.set(route.child, { name: route.child, kind: 'dir' });
    }
    if (names.size > 4096) throw new Error('Preview directory exceeds 4096 entries');
    return [...names.values()].sort(order);
  }
  async read(path, token) {
    const route = this.#route(path);
    if (route.kind === 'file') {
      const bytes = await this.store.read(this.context, route.name, token);
      if (!bytes) throw Object.assign(new Error('Preview cache file not found'), { code: 'ENOENT' });
      return bytes;
    }
    if (route.kind !== 'source') throw new Error('Cache directory is not a file');
    return this.source.read(path);
  }
  async mkdir(path) {
    if (this.#route(path).kind !== 'directory') throw new Error('Preview source is read-only');
  }
  async remove(path) {
    const route = this.#route(path);
    if (route.kind !== 'file') throw new Error('Preview source is read-only');
    return this.store.remove(this.context, route.name);
  }
  writeEligible(path) {
    try { return this.#route(path).kind === 'file'; }
    catch { return false; }
  }
  async begin(path, size, token) {
    const route = this.#route(path);
    if (route.kind !== 'file') throw new Error('Preview source is read-only');
    return this.store.begin(this.context, route.name, size, token);
  }
}
