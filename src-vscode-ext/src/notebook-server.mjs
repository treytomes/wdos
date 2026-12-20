// Dedicated external Node 24+ process per notebook. No REPL input API.
import { NotebookSession } from './notebook-session.mjs';
import format from './notebook-format.js';
import { IMAGE_LIMITS } from './notebook-images.mjs';
const { LIMITS } = format;
let session, running = false, closed = false;
const MAX_FRAME = 2 * 1024 * 1024;
function send(message, wait = false) {
  if (closed) return false;
  if (process.stdout.writableLength > MAX_FRAME) { void close(); return; }
  if (process.stdout.write(JSON.stringify(message) + '\n')) return true;
  if (!wait) return false;
  // PNG chunks await real stream backpressure, not sleeps or unbounded queues.
  return new Promise(resolve => {
    const finish = () => { process.stdout.off('drain', finish); process.stdout.off('close', finish); resolve(!closed); };
    process.stdout.once('drain', finish); process.stdout.once('close', finish);
  });
}
async function close() {
  if (closed) return;
  closed = true;
  await session?.stop();
  process.stdin.destroy();
}
async function handle(message) {
  const { id, method, params = {} } = message;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid notebook request ID.');
  if (running) { send({ id, error: 'Notebook already has a request in flight.' }); return; }
  running = true;
  try {
    if (method === 'start') {
      if (session) throw new Error('Notebook already started.');
      if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Notebook requires Node.js 24+.');
      for (const key of ['root', 'workspace', 'notebook'])
        if (params[key] != null && (typeof params[key] !== 'string' || params[key].length > 4096)) throw new Error('Invalid notebook path.');
      session = new NotebookSession({ ...params, onEvent: event => send({ event }, event.type.startsWith('image-')) });
      await session.boot();
      send({ id, result: { fingerprint: session.runtime.toolchain.fingerprint, limits: LIMITS, imageLimits: IMAGE_LIMITS } });
    } else if (method === 'execute') {
      if (!session) throw new Error('Start the notebook first.');
      send({ id, result: await session.execute(params.cell) });
    } else throw new Error('Unsupported notebook operation.');
  } catch (error) { send({ id, error: error.message }); }
  finally { running = false; }
}
let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  if (buffer.length > MAX_FRAME) { void close(); return; }
  for (;;) {
    const end = buffer.indexOf(10);
    if (end < 0) break;
    const line = buffer.subarray(0, end); buffer = buffer.subarray(end + 1);
    try { void handle(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(line))).catch(() => close()); }
    catch { void close(); }
  }
});
process.stdin.on('end', () => void close());
process.stdout.on('error', () => void close());
process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
