// A pooled, cancellable source reader. No evaluator or macro code runs here.
import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const load = (name) => import(pathToFileURL(resolve(workerData.root, name)).href);
const [{ readSource }, { Pair, Sym, MString, listItems }, { writeString }] =
  await Promise.all(['src/cog/reader.js', 'src/cog/values.js', 'src/cog/printer.js'].map(load));
parentPort.on('message', ({ id, source }) => {
  try {
    const parsed = readSource(source);
    const offsets = [0];
    for (const char of source) offsets.push(offsets.at(-1) + char.length);
    let count = 0;
    const node = (item, depth = 0) => {
      if (++count > 131072 || depth > 512) throw new Error('source metadata exceeds its node/depth limit');
      const value = item.value;
      const parts = value instanceof Pair && listItems(value);
      const result = {
        kind: value instanceof Pair ? 'list' : value instanceof Sym ? 'symbol' : value instanceof MString ? 'string' : 'literal',
        start: offsets[item.start], end: offsets[item.end],
        children: item.children.map((child) => node(child, depth + 1)),
      };
      if (value instanceof Sym) result.name = value.name;
      if (value instanceof MString) result.text = value.text;
      if (parts?.[0] instanceof Sym) result.head = parts[0].name;
      if (parts?.length === 2 && ['require', 'load'].includes(result.head)) {
        const target = parts[1];
        if (target instanceof MString) result.import = { kind: 'file', name: target.text, operation: result.head, form: writeString(value) };
        else if (result.head === 'require') {
          const quoted = target instanceof Pair && listItems(target);
          if (quoted?.length === 2 && quoted[0] instanceof Sym && quoted[0].name === 'quote' && quoted[1] instanceof Sym)
            result.import = { kind: 'library', name: quoted[1].name, operation: 'require', form: writeString(value) };
        }
      }
      return result;
    };
    parentPort.postMessage({ id, result: {
      nodes: parsed.nodes.map((item) => node(item)),
      error: parsed.error && { message: parsed.error.message, start: offsets[parsed.error.start] ?? source.length, end: offsets[parsed.error.end] ?? source.length },
    } });
  } catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
