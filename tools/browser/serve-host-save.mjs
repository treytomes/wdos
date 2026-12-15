/** Owned loopback server, random fresh origin, finite lifetime; no browser launch. */
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../dev-server.mjs';
const server = await startDevServer({ dir: fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/u, ''), port: 0 });
console.log(`${server.url}/tools/browser/g5-host-save.html`);
console.log('Isolated developer fixture; server closes in 20 minutes or Ctrl+C. Do not use a personal console.');
const timer = setTimeout(() => { void close(); }, 20 * 60 * 1000);
let closing = false;
async function close() {
  if (closing) return;
  closing = true; clearTimeout(timer); await server.close();
}
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
