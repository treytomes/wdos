import { DebugSession } from './debug-session.mjs';
import { MAX_BYTES } from './runtime.mjs';
const send = (message) => {
  const text = JSON.stringify(message);
  if (process.stdout.writableLength > MAX_BYTES * 2) { session.close(); process.exitCode = 1; return; }
  process.stdout.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
};
const session = new DebugSession(send);
let buffer = Buffer.alloc(0);
let control = Promise.resolve();
let pending = 0;
process.stdin.on('data', (data) => {
  buffer = Buffer.concat([buffer, data]);
  if (buffer.length > MAX_BYTES * 2) { console.error('DAP input exceeds limit'); process.exit(1); }
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n'); if (end < 0) break;
    const match = /^Content-Length:\s*(\d+)$/im.exec(buffer.subarray(0, end).toString());
    if (!match || Number(match[1]) > MAX_BYTES) { console.error('Invalid DAP frame'); process.exit(1); }
    const length = Number(match[1]); if (buffer.length < end + 4 + length) break;
    const body = buffer.subarray(end + 4, end + 4 + length); buffer = buffer.subarray(end + 4 + length);
    let message;
    try { message = JSON.parse(body.toString('utf8')); }
    catch { console.error('Invalid DAP JSON'); continue; }
    if (message?.type !== 'request' || typeof message.command !== 'string') continue;
    if (pending >= 32) {
      session.message({ type: 'response', request_seq: message.seq, command: message.command,
        success: false, message: 'Too many pending debugger requests.' });
      continue;
    }
    pending++;
    const run = () => session.request(message).finally(() => { pending--; });
    // Input, pause and termination must be able to service a running evaluation.
    if (['pause', 'terminate', 'disconnect', 'wdos/input'].includes(message.command)) run();
    else control = control.then(run);
  }
});
process.stdin.on('end', () => session.close().then(() => process.exit(0)));
process.on('SIGTERM', () => session.close().then(() => process.exit(0)));
