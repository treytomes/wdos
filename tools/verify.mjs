/** The agreed headless QA entry point; never deploys or rebuilds compiler seeds. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export const verificationSteps = [
  { name: 'atlas descriptor', args: ['tools/make-font-atlas.mjs', '--check'] },
  { name: 'atlas generation', args: ['tools/make-font-atlas.mjs'] },
  { name: 'compiler fixpoint', args: ['tools/build-compiler.mjs', '--check'] },
  { name: 'typecheck', args: ['node_modules/typescript/bin/tsc', '--noEmit'] },
  { name: 'all registered headless paces', args: ['tools/paces-run.mjs'] },
];

/** @param {{ name: string, args: string[] }} step */
function runStep(step) {
  console.log(`verify: ${step.name}`);
  const result = spawnSync(process.execPath, step.args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  return result.status === 0 && !result.error ? 0 : 1;
}

/** @param {(step: { name: string, args: string[] }) => number} run */
export function verify(run = runStep) {
  for (const step of verificationSteps) {
    if (run(step) !== 0) return 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Usage: npm run verify (no filters; use npm run paces for focused checks)');
    process.exitCode = 2;
  } else process.exitCode = verify();
}
