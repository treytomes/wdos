// Serialized into the fresh test profile's actual webview by CDP. No production
// globals, commands, flags or hooks are added. Tests use the real preview broker.
export async function runCacheNativeProbe({ base, request, Client, provider, directory }) {
  const { Host, Memory } = await import(new URL('src/os/index.js', base));
  const { createRoot } = await import(new URL('src/fs/root.js', base));
  const { HostProvider } = await import(new URL('src/fs/providers/host.js', base));
  const { STATUS, OPEN, SEEK } = await import(new URL('src/fs/status.js', base));
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const pause = () => new Promise(resolve => setTimeout(resolve, 0));
  const all = [], messages = [];
  const packet = (op, target, path) => {
    const name = new TextEncoder().encode(path), bytes = new Uint8Array(12 + name.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, target, true); view.setUint32(4, op, true); bytes.set(name, 12); return bytes;
  };
  const invoke = (host, bytes) => {
    host.memory.writeBytes(256, bytes); return host.syscall(31, 12, 256, bytes.length);
  };
  const settled = async (host, bytes) => {
    for (let i = 0; i < 2000; i++) {
      const result = invoke(host, bytes); if (result !== STATUS.pending) return result;
      await pause();
    }
    throw new Error('Native PNG call did not settle');
  };
  const make = () => {
    const client = new Client({ directory, request: body => {
      messages.push({ action: body.action, count: body.count, bytes: body.bytes?.length ?? 0 });
      return request(body);
    } });
    const refuse = () => Promise.reject(new Error('Source writes remain read-only'));
    const home = provider(HostProvider, STATUS, OPEN, SEEK, client, { read: refuse,
      stat: path => client.metadata('stat', path), list: path => client.metadata('list', path) });
    const vfs = createRoot({ home });
    const host = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} }, vfs });
    host.bitmapFiles.policy = client.policy(); host.bitmapFiles.codec = client.codec();
    all.push(host); return { host, vfs, client };
  };
  let release = () => {};
  try {
    // Actual native broker admission is shared even for /tmp operations. Gates
    // are after admission but before the codec creates backing buffers.
    const jobs = [make(), make(), make()];
    let snapshots = 0, encodes = 0, openCalls = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const paths = ['/home/' + directory + '/native-cancel.png', '/tmp/native-saved.png', '/tmp/native-third.png'];
    const packets = jobs.map(({ host, vfs }, index) => {
      const id = host._graphics.bitmaps.add({ width: 8, height: 8, data: new Uint8ClampedArray(256) });
      const get = host._graphics.bitmaps.get.bind(host._graphics.bitmaps);
      host._graphics.bitmaps.get = value => { snapshots++; return get(value); };
      const open = vfs.open.bind(vfs);
      vfs.open = (...args) => { openCalls++; return open(...args); };
      const codec = host.bitmapFiles.codec;
      host.bitmapFiles.codec = { ...codec, async encode(plane) { encodes++; await gate; return codec.encode(plane); } };
      return packet(208, id, paths[index]);
    });
    invoke(jobs[0].host, packets[0]); invoke(jobs[1].host, packets[1]);
    for (let i = 0; i < 2000 && encodes !== 2; i++) await pause();
    check(encodes === 2, 'Two native grants did not reach gated encode');
    check(await settled(jobs[2].host, packets[2]) === STATUS.invalid, 'Third native PNG must refuse');
    check(snapshots === 2 && encodes === 2 && openCalls === 0, 'Third PNG allocated/snapshotted/buffered before admission');
    jobs[0].host.cancelBitmapFiles();
    check(await settled(jobs[2].host, packets[2]) === STATUS.invalid, 'Cancelled unsettled encode must retain its grant');
    release();
    check(await settled(jobs[1].host, packets[1]) === packets[1].length, '/tmp save through opted-in profile failed');
    let granted;
    for (let i = 0; i < 2000; i++) {
      try { granted = await jobs[2].client.acquire(207, '/tmp/check-drain.png'); break; }
      catch { await pause(); }
    }
    check(!!granted, 'Settled cancellation did not drain');
    await granted.finish();
    const load = packet(207, 1, '/tmp/native-saved.png');
    check(await settled(jobs[1].host, load) === load.length, 'Opted-in /tmp reload failed');

    // Cache + noncache source decodes retain their shared grants through the
    // actual Host result boundary. A third source operation buffers nothing.
    const reads = [make(), make(), make()];
    const paths2 = ['/home/' + directory + '/opaque.png', '/home/native-source.png', '/home/native-source.png'];
    let decodes = 0, thirdBytes = 0, thirdGrants = 0;
    const decodeGate = new Promise(resolve => { release = resolve; });
    const readPackets = reads.map(({ host, vfs }, index) => {
      const codec = host.bitmapFiles.codec;
      host.bitmapFiles.codec = { ...codec, async decode(...args) { decodes++; await decodeGate; return codec.decode(...args); } };
      if (index === 2) {
        const acquire = host.bitmapFiles.policy.acquire;
        host.bitmapFiles.policy.acquire = async (...args) => {
          const lease = await acquire(...args); thirdGrants++; return lease;
        };
        const read = vfs.read.bind(vfs);
        vfs.read = (...args) => { thirdBytes += args[1].length; return read(...args); };
      }
      return packet(207, 1, paths2[index]);
    });
    invoke(reads[0].host, readPackets[0]); invoke(reads[1].host, readPackets[1]);
    for (let i = 0; i < 2000 && decodes !== 2; i++) await pause();
    check(decodes === 2, 'Cache/source native decode gates did not arrive');
    check(await settled(reads[2].host, readPackets[2]) === STATUS.invalid, 'Third native source load must refuse');
    check(decodes === 2 && thirdBytes === 0, 'Third source load buffered before admission');
    release();
    for (let i = 0; i < 2000 && reads.slice(0, 2).some(j => !j.host.bitmapFiles.active?.done); i++) await pause();
    check(reads.slice(0, 2).every(j => j.host.bitmapFiles.active?.done && !j.host.bitmapFiles.active.accepted),
      'Native decoded results were not retained at the unaccepted boundary');
    check(await settled(reads[2].host, readPackets[2]) === STATUS.invalid, 'Unaccepted native decoded results released grants');
    reads[0].host.cancelBitmapFiles();
    check(await settled(reads[1].host, readPackets[1]) === readPackets[1].length, 'Native source PNG failed');
    // Positively establish a free slot before testing encoded-size refusal.
    let free;
    for (let i = 0; i < 2000; i++) {
      try { free = await reads[2].client.acquire(207, '/tmp/native-size-control.png'); break; }
      catch { await pause(); }
    }
    check(!!free, 'Native read charges did not drain'); await free.finish();
    const over = packet(207, 1, '/home/native-oversized.png');
    check(await settled(reads[2].host, over) === STATUS.invalid, 'Native source 4MiB cap did not refuse');
    check(thirdGrants === 1, 'Oversized native source was refused by admission, not its encoded cap');
    check(thirdBytes === 0 && reads[2].host.bitmapFiles.decodes === 0, 'Oversized source buffered before refusal');
    for (const path of ['/home/native-source.png', '/home/new-source.lisp', '/home/cache/nested/bad.png',
      '/home/cache/CON.png', '/home/cache/execute.lisp']) {
      const fd = await reads[2].vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
      check(fd < 0, 'Native source/noncanonical/non-PNG write gained authority: ' + path);
    }
    for (const body of [
      { action: 'acquire', operation: 'write', path: '/home/cache/../outside.png' },
      { action: 'acquire', operation: 'write', path: '/home/cache/a.png', nativeRoot: '/tmp/forged' },
      { action: 'append', token: 'forged', ack: 'forged', offset: 0, bytes: new Uint8Array(65536) },
    ]) {
      let refused = false; try { await request(body); } catch { refused = true; }
      check(refused, 'Forged native broker request accepted');
    }
    check(messages.every(m => m.bytes <= 65536 && (!m.count || m.count <= 65536)), 'Cache chunk limit exceeded');
    return { nativeBroker: true, encodeSnapshots: snapshots, gatedEncodes: encodes,
      gatedDecodes: decodes, thirdSourceBytes: thirdBytes, chunkRequests: messages.length,
      cacheAndSourceAndTmp: true, cancelledChargesRetained: true, unacceptedChargesRetained: true,
      sourceAndForgedWritesRefused: true, oversizedSourceGrant: thirdGrants };
  } finally { release(); for (const host of all) host.closeFiles(); }
}
