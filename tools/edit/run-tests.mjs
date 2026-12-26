/** Typed CLI boundary for the retained actual-VM EDIT test fixture. */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPackaging } from './packaging.mjs';

const args = process.argv.slice(2);
let suite = '', vm = '', filter = '';
for (let i = 0; i < args.length; i += 2) {
  const name = args[i], value = args[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
  if (name === '--suite') suite = value;
  else if (name === '--vm') vm = value;
  else if (name === '--check') filter = value;
  else throw new Error(`Unknown argument: ${name}`);
}
if (vm && !['compiled', 'reference'].includes(vm)) throw new Error('Unknown VM');
if (suite && !['model', 'files', 'editing', 'search', 'workspace', 'scale', 'syntax-scale', 'host', 'packaging'].includes(suite))
  throw new Error(`Unknown suite: ${suite}`);
if (vm === 'reference' && suite === 'host') throw new Error('Host suite is compiled-only');
if (suite === 'packaging') {
  if (filter && !'EDIT packaging'.toLowerCase().includes(filter.toLowerCase())) throw new Error('No EDIT checks selected');
  checkPackaging();
} else {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../tests/edit/runner.mjs', import.meta.url)), ...args],
    { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
