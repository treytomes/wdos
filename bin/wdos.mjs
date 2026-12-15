#!/usr/bin/env node
import { runScript } from '../src/node/script.mjs';
const usage = 'Usage: wdos [--timeout MS] [--max-output BYTES] [--writable-home] [--] file-or-directory [args...]';
// Only this executable owns process termination. Normal completion must retain
// ordinary backpressure; a failed/cancelled VM must not wait forever on a pipe.
/** @param {number} status @param {string} diagnostic */
function finishFailure(status, diagnostic) {
  const timer = setTimeout(() => process.exit(status), 250);
  let pending = 2;
  const flushed = () => {
    if (--pending === 0) { clearTimeout(timer); process.exit(status); }
  };
  // Empty stdout write is an ordered fence behind any already-accepted bytes.
  // The stderr diagnostic can itself be blocked; the same deadline bounds both.
  try { process.stdout.write('', flushed); } catch { flushed(); }
  try { process.stderr.write(diagnostic, flushed); } catch { flushed(); }
}
const argv = process.argv.slice(2);
let timeout = 30000, maxOutput = 4 * 1024 * 1024, writable = false, file;
/** @type {string|undefined} */ let diagnostic;
try {
  while (argv.length) {
    const option = /** @type {string} */ (argv.shift());
    if (option === '--') { file = argv.shift(); break; }
    if (option === '--help') { process.stdout.write(usage + '\n'); process.exitCode = 0; break; }
    if (option === '--writable-home') { writable = true; continue; }
    if (option === '--timeout' || option === '--max-output') {
      const value = argv.shift();
      if (!value || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error(`${option} requires a positive integer`);
      if (option === '--timeout') timeout = Number(value); else maxOutput = Number(value);
      if (timeout > 2147483647 || maxOutput > 64 * 1024 * 1024) throw new Error('limit exceeds supported maximum');
      continue;
    }
    if (option.startsWith('-')) throw new Error(`unknown option: ${option}`);
    file = option;
    break;
  }
  if (!file && process.exitCode === undefined) throw new Error('missing script path');
} catch (error) {
  diagnostic = `wdos: ${error instanceof Error ? error.message : String(error)}\n${usage}\n`;
  process.exitCode = 2;
}
if (file && process.exitCode === undefined) {
  const controller = new AbortController();
  const interrupt = () => controller.abort('SIGINT');
  const terminate = () => controller.abort('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  // A broken stdout pipe must not become an unhandled Node exception.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  try {
    const result = await runScript(file, argv, { timeout, maxOutput, writable, signal: controller.signal });
    process.exitCode = result.status;
    if (result.diagnostic !== undefined) diagnostic = `wdos: ${result.diagnostic}\n`;
  } catch (error) {
    process.exitCode = 1;
    diagnostic = `wdos: ${error instanceof Error ? error.message : String(error)}\n`;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.stdin.pause();
    // An unread piped stdin must not keep this one-shot process alive.
    process.stdin.destroy();
  }
}
if (diagnostic !== undefined) finishFailure(Number(process.exitCode ?? 1), diagnostic);
