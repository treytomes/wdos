// Real finite compiled source run, in external Node without eval/--input-type
// flags that would otherwise be inherited by the actual worker_threads child.
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
const [runtime, workspace, entry] = process.argv.slice(2);
const { runScript } = await import(pathToFileURL(runtime + '/src/node/script.mjs').href);
const result = await runScript(entry, [], { workspace, input: Readable.from([]), timeout: 120000 });
if (result.diagnostic) process.stderr.write(result.diagnostic + '\n');
process.exitCode = result.status;
