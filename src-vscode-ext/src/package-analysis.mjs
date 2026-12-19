// Advisory literal dependencies: use the actual reader, never evaluate source,
// run macros or broaden the packager's exact allowlist.
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function literalDependencies(prepared, root) {
  const load = name => import(pathToFileURL(resolve(root, name)).href);
  const [{ readAll }, { Pair, Sym, MString, NIL }, { COG_LIBRARY }, { appPath }, images] = await Promise.all([
    'src/cog/reader.js', 'src/cog/values.js', 'src/cog/kernel.js', 'src/app/bundle.js', 'src/cog/images.js',
  ].map(load));
  const listed = new Set(prepared.files.map(file => file.path));
  const library = new Set([...COG_LIBRARY.map(file => '/' + file), ...images.COG_IMAGES.map(images.imagePath)]);
  const warnings = [], dependencies = [];
  let visited = 0;
  const warn = value => { if (warnings.length < 128) warnings.push(value); };
  for (const file of prepared.files.filter(file => file.path.endsWith('.lisp'))) {
    let forms;
    try { forms = readAll(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(file.base64, 'base64'))); }
    catch (error) { warn({ file: file.path, kind: 'reader', message: error.message }); continue; }
    const pending = [...forms], seen = new WeakSet();
    while (pending.length) {
      const form = pending.pop();
      if (!(form instanceof Pair) || seen.has(form)) continue;
      if (++visited > 250000) {
        warn({ file: file.path, kind: 'limit', message: 'Literal analysis reached its 250000-node limit; remaining dependencies are unverified' });
        return { dependencies, warnings };
      }
      seen.add(form);
      const name = form.car instanceof Sym ? form.car.name : null;
      if (['quote', 'quasiquote', 'syntax', 'quasisyntax'].includes(name)) continue;
      if (['require', 'load', 'run-file', 'call-with-input-file', 'open-input-file', 'open-binary-input-file', 'load-image', 'sfx-load'].includes(name)) {
        const arg = form.cdr instanceof Pair ? form.cdr.car : null;
        let literal, target;
        if (arg instanceof MString) literal = arg.text;
        else if (name === 'require' && arg instanceof Pair && arg.car instanceof Sym && arg.car.name === 'quote' &&
            arg.cdr instanceof Pair && arg.cdr.car instanceof Sym && arg.cdr.cdr === NIL)
          literal = '/lib/' + arg.cdr.car.name + '.lisp';
        if (literal === undefined) {
          warn({ file: file.path, kind: 'dynamic', message: name + ' has a computed argument; its dependency is unverified' });
        } else {
          try {
            if (literal.includes('\0') || [...literal].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff))
              throw new Error('Invalid scalar/NUL dependency path');
            if (library.has(literal)) target = literal;
            else {
              if (literal.startsWith('/') && !literal.startsWith('/app/')) throw new Error('Dependency is outside packaged /app or the provided /lib inventory');
              if (literal === '~' || literal.startsWith('~/')) throw new Error('Home expansion refers to ephemeral /home, not packaged source');
              target = literal.startsWith('/app/') ? posix.normalize(literal.slice(5))
                : posix.normalize(posix.join(posix.dirname(file.path), literal));
              appPath(target);
              if (!listed.has(target) && ['load', 'run-file'].includes(name) && listed.has(target + '/init.lisp')) target += '/init.lisp';
              if (!listed.has(target)) warn({ file: file.path, kind: 'missing', literal, target,
                message: 'Literal ' + name + ' target is not listed: ' + target });
            }
            if (dependencies.length < 2048) dependencies.push({ file: file.path, operation: name, literal, target });
            else warn({ file: file.path, kind: 'limit', message: 'Dependency report reached its 2048-entry limit' });
          } catch (error) { warn({ file: file.path, kind: 'path', literal, message: error.message }); }
        }
      }
      // List spines are not call expressions. Inspect argument datums only;
      // otherwise (list require "x") would invent a require call in its tail.
      const args = [], spine = new WeakSet();
      let tail = form.cdr;
      while (tail instanceof Pair && !spine.has(tail)) {
        spine.add(tail); args.push(tail.car); tail = tail.cdr;
        if (args.length > 65536) {
          warn({ file: file.path, kind: 'limit', message: 'Argument scan reached its 65536-cell limit; remaining dependencies are unverified' });
          break;
        }
      }
      if (name === 'define' || name === 'lambda') args.shift(); // signature/parameters are data
      if (name === 'define-syntax' || name === 'syntax-rules') {
        warn({ file: file.path, kind: 'macro', message: 'Macro-introduced dependencies are unverified; no macro was executed' });
        continue;
      }
      if (['let', 'let*', 'letrec', 'letrec*', 'do'].includes(name)) {
        if (args[0] instanceof Sym) args.shift(); // named let
        const bindings = args.shift(), cells = new WeakSet();
        let binding = bindings;
        while (binding instanceof Pair && !cells.has(binding)) {
          cells.add(binding);
          let values = binding.car instanceof Pair ? binding.car.cdr : null;
          const valueCells = new WeakSet();
          while (values instanceof Pair && !valueCells.has(values)) {
            valueCells.add(values); pending.push(values.car); values = values.cdr;
          }
          binding = binding.cdr;
        }
      }
      for (const arg of args) pending.push(arg);
    }
  }
  return { dependencies, warnings };
}
