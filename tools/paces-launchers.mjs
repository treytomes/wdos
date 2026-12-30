// #93: fixtures distinguish directory main entry from quiet import.
import assert from 'node:assert/strict';
import { typeLines } from './cog-transcripts.mjs';
import { SEED_FILES } from '../src/cog/programs.js';
import { createRoot } from '../src/fs/root.js';
const names = ['bfxr','breakout','jezzball','tetris','pong','nibbles'];
const defaults = `(and ${names.map(n => `(procedure? ${n})`).join(' ')})`;
const absent = `(and ${names.map(n => `(guard (e (#t #t)) ${n} #f)`).join(' ')})`;
for (const compiled of [false,true]) {
  const options = {compiled,boot:true};
  assert.equal(await typeLines([defaults],options), '> #t\n> ');
  assert.equal(await typeLines([absent],{compiled,boot:false}), '> #t\n> ');
  const missing = await typeLines(['(bfxr)', "(pong 'easy)", '(nibbles 2)', defaults], options);
  assert.equal(missing.match(/error:/gu)?.length,3,missing);
  assert.ok(missing.endsWith('> #t\n> '),missing);
  for (const name of ['bfxr','pong','nibbles']) assert.ok(missing.includes('/usr/' + (name === 'bfxr' ? 'util/' : 'games/') + name), missing);
  let audio = 0;
  const seed = names.map(name => /** @type {const} */ ([`/usr/${name === 'bfxr' ? 'util' : 'games'}/${name}/init.lisp`,
    `(display "LOAD:${name};") (define (${name}-run! . opts) (display opts) (display "OPTION:${name};")) (when (main-module?) (display "MAIN:${name};"))`]));
  const vfs = createRoot({seed:[...SEED_FILES,...seed],audio:()=>{audio++;throw Error('unexpected audio');}});
  const output = await typeLines(['(cd "/tmp")',...names.map(n=>`(guard (e (#t #t)) (${n} 1 2) #f)`), '777',
    ...names.map(n=>`(${n})`),"(pong 'easy)",'(nibbles 2)', '(current-directory)'],{...options,vfs});
  assert.doesNotMatch(output,/error:/u);
  assert.equal(output.split('777')[0]?.match(/#t/gu)?.length,6,output);
  assert.doesNotMatch(output.split('777')[0] ?? '',/LOAD:|MAIN:|OPTION:/u);
  for (const n of names) assert.equal(output.split(`MAIN:${n};`).length,2,output);
  assert.match(output,/\(easy\)OPTION:pong;/u);assert.match(output,/\(2\)OPTION:nibbles;/u);
  assert.ok(output.endsWith('"/tmp"\n> '),output);assert.equal(audio,0);
  const init = names.map(n=>`(define (${n}) 93)`).join('\n');
  const home = await typeLines([`(+ ${names.map(n=>`(${n})`).join(' ')})`],{...options,files:{'/home/init.lisp':init}});
  assert.equal(home,'> 558\n> ');
  console.log('PASS launcher defaults, bare, missing, lazy, option, cwd and home controls',compiled);
}
