/** Actual Lisp synthesis in both VMs; never a JS implementation substitute. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { check, group, report } from './paces-fixtures.mjs';
import { typeLines } from './cog-transcripts.mjs';
import { RecordingAudioBackend } from '../src/os/audio-backend.js';

const setup = [
  "(require 'audio-synth)",
  '(define (all-samples? v predicate) (let loop ((i 0)) (if (= i (vector-length v)) #t (and (predicate (vector-ref v i)) (loop (+ i 1))))))',
  '(define (refuses? thunk) (guard (e (else #t)) (thunk) #f))',
];
/** @param {string} expression @param {boolean} compiled */
async function truth(expression, compiled) {
  const text = await typeLines([...setup, expression], { compiled, boot: true, lib: true });
  assert.ok(text.endsWith('#t\n> '), text);
  assert.doesNotMatch(text, /error:/u);
}

/** @type {Array<[string,string]>} */
const cases = [
  ['exact PRNG golden states and seed extremes',
    '(and (= (%synth-next 1) 48271) (= (%synth-next 48271) 182605794) (= (%synth-seed 0) 1) (= (%synth-seed 2147483646) 1))'],
  ['quantization ties, clamp and signed16 extrema',
    "(equal? (map audio-float->signed16 '(0 1 -1 2 -2 1/65536 -1/65536 3/65536 -3/65536)) '(0 32767 -32768 32767 -32768 1 -1 2 -2))"],
  ['conversion is explicit, strict clips unchanged',
    '(and (refuses? (lambda () (audio-clip #(0.0) 8000))) (equal? (audio-clip-samples (audio-floats->clip #(0.0 1.0 -1.0) 8000)) #(0 32767 -32768)))'],
  ['normalization separate, copies input and handles silence',
    '(let ((v #(2.0 -4.0 0.0))) (and (equal? (audio-normalize-samples v 0.5) #(0.25 -0.5 0.0)) (equal? v #(2.0 -4.0 0.0)) (equal? (audio-normalize-samples #(0 0) 1) #(0.0 0.0)) (refuses? (lambda () (audio-normalize-samples v 2)))))'],
  ['all waveform shapes and exact simple pitch',
    "(let ((p '((attack . 0) (release . 0) (amplitude . 1) (frequency . 2000)))) (and (equal? (audio-synth-samples (cons '(waveform . square) p) 8000 1/1000 0) #(1.0 1.0 -1.0 -1.0 1.0 1.0 -1.0 -1.0)) (equal? (audio-synth-samples (cons '(waveform . saw) p) 8000 1/2000 0) #(-1.0 -0.5 0.0 0.5)) (equal? (audio-synth-samples (cons '(waveform . triangle) p) 8000 1/2000 0) #(-1.0 0.0 1.0 0.0)) (< (abs (vector-ref (audio-synth-samples (cons '(waveform . sine) p) 8000 1/2000 0) 1)) 1.000000001)))"],
  ['duration floor and explicit rate preserved',
    "(let ((c (audio-synthesize '() 11025 1/100 5))) (and (= (audio-clip-sample-count c) 110) (= (audio-clip-sample-rate c) 11025) (= (audio-clip-duration c) 22/2205)))"],
  ['attack and release including overlap and zero endpoints',
    "(let ((v (audio-synth-samples '((frequency . 0) (amplitude . 1) (attack . 1/1000) (release . 1/1000)) 8000 1/500 2))) (and (= (vector-ref v 0) 0) (= (vector-ref v 4) 0.5) (= (vector-ref v 15) 0) (all-samples? v (lambda (x) (<= 0 x 1)))))"],
  ['deterministic noise, seed differences, no parameter mutation',
    "(let* ((p '((noise . 1))) (a (audio-synth-samples p 8000 1/100 42)) (b (audio-synth-samples p 8000 1/100 42)) (c (audio-synth-samples p 8000 1/100 43))) (and (equal? a b) (not (equal? a c)) (equal? p '((noise . 1))) (all-samples? a (lambda (x) (<= -1 x 1)))))"],
  ['slide and vibrato change pitch independently',
    "(let ((a (audio-synth-samples '((waveform . sine)) 8000 1/100 1))) (and (not (equal? a (audio-synth-samples '((waveform . sine) (slide . 1000)) 8000 1/100 1))) (not (equal? a (audio-synth-samples '((waveform . sine) (vibrato-depth . 100) (vibrato-rate . 20)) 8000 1/100 1)))))"],
  ['filters bounded, silence and high-pass endpoint',
    "(and (all-samples? (audio-synth-samples '((low-pass . 0)) 8000 1/100 2) zero?) (all-samples? (audio-synth-samples '((high-pass . 1)) 8000 1/100 2) zero?) (let ((v (audio-synth-samples '((attack . 0) (release . 0) (frequency . 0) (amplitude . 1) (low-pass . 0.5)) 8000 1/2000 0))) (equal? v #(0.5 0.75 0.875 0.9375))))"],
  ['amplitude silence, Nyquist clamp and filter overshoot bounded',
    "(and (all-samples? (audio-synth-samples '((amplitude . 0)) 8000 0.01 1) zero?) (equal? (audio-synth-samples '((frequency . 20000)) 8000 0.01 1) (audio-synth-samples '((frequency . 4000)) 8000 0.01 1)) (all-samples? (audio-synth-samples '((amplitude . 1) (frequency . 100) (attack . 0) (release . 0) (high-pass . 0.01)) 8000 0.01 1) (lambda (x) (and (finite? x) (<= -1 x 1)))))"],
  ['vector helpers reject count and five-second limits',
    "(and (refuses? (lambda () (audio-floats->clip (make-vector 40001 0) 8000))) (refuses? (lambda () (audio-floats->clip (make-vector 240001 0) 48000))) (refuses? (lambda () (audio-normalize-samples #() 1))) (refuses? (lambda () (audio-normalize-samples #(1) +nan.0))))"],
  ['all presets deterministic, varied, and finite',
    "(every (lambda (name) (let* ((p (audio-synth-preset name 42)) (c (audio-synthesize p 8000 1/100 42))) (and (equal? p (audio-synth-preset name 42)) (not (equal? p (audio-synth-preset name 43))) (audio-clip? c)))) '(pickup jump laser hit explosion))"],
  ['randomization and mutation bounded, explicit, nonmutating',
    "(let* ((p (audio-synth-parameters '())) (m (audio-synth-mutate p 42 0.01))) (and (equal? p (audio-synth-parameters '())) (equal? p (audio-synth-mutate p 42 0)) (equal? m (audio-synth-mutate p 42 0.01)) (not (equal? m p)) (equal? (audio-synth-randomize 42) (audio-synth-randomize 42)) (not (equal? (audio-synth-randomize 42) (audio-synth-randomize 43))) (every (lambda (field) (<= (abs (- (cdr (assq (car field) m)) (cdr (assq (car field) p)))) (+ 1e-9 (* 0.01 (- (list-ref field 3) (list-ref field 2)))))) %synth-fields)))"],
  ['malformed and unknown parameters refuse',
    "(every (lambda (p) (refuses? (lambda () (audio-synthesize p 8000 0.01 1)))) '(#f ((unknown . 1)) ((frequency . 1) (frequency . 2)) ((waveform . noise)) ((amplitude . 2)) ((attack . -1)) ((duty . 0)) ((frequency 440)) (frequency) ((noise . 1) . 2)))"],
  ['all numeric field limits validated',
    "(every (lambda (f) (and (refuses? (lambda () (audio-synth-parameters (list (cons (car f) (- (list-ref f 2) 1)))))) (refuses? (lambda () (audio-synth-parameters (list (cons (car f) (+ (list-ref f 3) 1)))))))) %synth-fields)"],
  ['nonfinite data, params and conversion refuse',
    "(every (lambda (x) (and (refuses? (lambda () (audio-float->signed16 x))) (refuses? (lambda () (audio-floats->clip (vector 0 x) 8000))) (refuses? (lambda () (audio-normalize-samples (vector x) 1))) (refuses? (lambda () (audio-synth-parameters (list (cons 'frequency x))))))) (list +nan.0 +inf.0 -inf.0 #f 'oops))"],
  ['duration, rate, seed, amount and preset errors',
    "(and (every (lambda (args) (refuses? (lambda () (apply audio-synthesize args)))) (list (list '() 7999 1 0) (list '() 48001 1 0) (list '() 8000 0 0) (list '() 8000 6 0) (list '() 8000 1/100000 0) (list '() 8000 +inf.0 0) (list '() 8000 1 -1) (list '() 8000 1 2147483647) (list '() 8000 1 1.0))) (refuses? (lambda () (audio-synth-mutate '() 1 2))) (refuses? (lambda () (audio-synth-preset 'bad 1))) (refuses? (lambda () (audio-floats->clip #() 8000))) (refuses? (lambda () (audio-floats->clip #(0) 7999))))"],
  ['standard streams and last result preserved by quiet require',
    '(equal? (with-output-to-string (lambda () (audio-synthesize \'() 8000 0.01 1) (display "plain") (write 123))) "plain123")'],
  ['maximum clip bound and work sanity',
    "(let ((c (audio-synthesize '((frequency . 0) (attack . 0) (release . 0)) 48000 5 0))) (and (= (audio-clip-sample-count c) 240000) (= (audio-clip-duration c) 5) (= (audio-clip-sample c 239999) 16384)))"],
];

group('pure synthesis actual evaluators');
for (const [name, expr] of cases) {
  for (const compiled of [false, true]) {
    await check(`${compiled ? 'compiled' : 'reference'} ${name}`, () => truth(expr, compiled));
  }
}

await check('cross-evaluator wave/noise/filter/preset floating and integer tolerances', async () => {
  const exprs = [
    ...['square', 'saw', 'sine', 'triangle'].map(w =>
      `(audio-synth-samples '((waveform . ${w}) (noise . 0.3) (slide . -1000) (vibrato-depth . 30) (vibrato-rate . 20) (low-pass . 0.4) (high-pass . 0.02)) 8000 0.01 42)`),
    ...['pickup','jump','laser','hit','explosion'].map(p => `(audio-synth-samples (audio-synth-preset '${p} 42) 8000 0.01 42)`),
    '(audio-synth-samples (audio-synth-randomize 42) 8000 0.01 42)',
    "(audio-synth-samples (audio-synth-mutate (audio-synth-preset 'laser 42) 43 0.05) 8000 0.01 42)",
  ];
  /** @param {boolean} compiled */
  async function samples(compiled) {
    const text = await typeLines([...setup, ...exprs.map(e => `(begin (write ${e}) (newline))`),
      ...exprs.map(e => `(begin (write (audio-clip-samples (audio-floats->clip ${e} 8000))) (newline))`)], { compiled, boot: true, lib: true });
    assert.doesNotMatch(text, /error:/u);
    return [...text.matchAll(/#\(([^()]*)\)/gu)].map(m => (m[1] ?? '').trim().split(/\s+/u).map(Number));
  }
  const [a,b] = await Promise.all([samples(false), samples(true)]);
  assert.equal(a.length,22); assert.equal(b.length,22);
  for(let i=0;i<a.length;i++) {
    const x=a[i]??[],y=b[i]??[];assert.equal(x.length,80);assert.equal(y.length,80);
    for(let j=0;j<x.length;j++) assert.ok(Math.abs((x[j]??NaN)-(y[j]??NaN)) <= (i<11 ? 1e-9 : 1), `row ${i} sample ${j}`);
  }
});
await check('quiet cached require preserves definition identity and interactive last result', async () => {
  for (const compiled of [false,true]) {
    const text=await typeLines(["(require 'audio-synth)", "(define original audio-synthesize)", '77',
      "(require 'audio-synth)", "(and (= _ 77) (eq? original audio-synthesize))"],
      {compiled,boot:true,lib:true});
    assert.ok(text.endsWith('#t\n> '),text);assert.doesNotMatch(text,/error:/u);
  }
});
await check('every optional synthesis procedure has the authority docstring in both evaluators', async () => {
  const authority=readFileSync(new URL('../lib/documentation.lisp',import.meta.url),'utf8');
  const entries=[...authority.matchAll(/\((audio-(?:synth[^ ]*|float->signed16|floats->clip|normalize-samples)) "Audio" procedure "([^"]*)"\s+"([^"]*)"\)/gu)];
  assert.equal(entries.length,9);
  const expr=`(and ${entries.map(m=>`(equal? (documentation '${m[1]}) ${JSON.stringify(`${m[2]}\n${m[3]}`)})`).join(' ')})`;
  for(const compiled of [false,true]) await truth(expr,compiled);
});
await check('synthesis never touches unavailable device or backend', async () => {
  for(const compiled of [false,true]) {
    let backendCalls=0;
    const text=await typeLines([...setup, "(audio-clip? (audio-synthesize (audio-synth-preset 'hit 42) 8000 0.01 42))"],{
      compiled,boot:true,lib:true,audio:()=>{backendCalls++;throw new Error('synthesis touched backend');}});
    assert.ok(text.endsWith('#t\n> '),text);assert.equal(backendCalls,0);
  }
});
await check('compiled image restores parameters samples clips and cached library identity', async () => {
  const text=await typeLines([...setup,
    "(define p (audio-synth-preset 'pickup 42))",
    '(define samples (audio-synth-samples p 8000 0.01 42))',
    '(define clip (audio-floats->clip samples 8000))',
    '(define alias clip)', '(define generator audio-synthesize)',
    '(save "/home/synth.image")', '(set! p #f)', '(set! clip #f)',
    '(restore "/home/synth.image")', "(require 'audio-synth)",
    '(and (audio-clip? clip) (eq? clip alias) (eq? generator audio-synthesize) (equal? samples (audio-synth-samples p 8000 0.01 42)) (equal? (audio-clip-samples clip) (audio-clip-samples (audio-synthesize p 8000 0.01 42))))'],
    {compiled:true,boot:true,lib:true});
  assert.ok(text.includes('saved /home/synth.image'),text);
  assert.ok(text.endsWith('#t\n> '),text);assert.doesNotMatch(text,/error:/u);
});
await check('seeded generation before pending terminal read preserves replay and output', async () => {
  for(const compiled of [false,true]) {
    const backend=new RecordingAudioBackend();
    const text=await typeLines([...setup,
      '(define p (audio-synth-preset \'hit 42))',
      '(begin (let ((clip (audio-synthesize p 8000 0.01 42))) (display "synth-once:") (audio-play! clip 0.02) (call-with-input-file "/dev/console" read-line)))',
      'accepted', '(audio-stop-all!)',
      '(equal? (audio-clip-samples (audio-synthesize p 8000 0.01 42)) (audio-clip-samples (audio-synthesize p 8000 0.01 42)))'],
      {compiled,boot:true,lib:true,audio:()=>backend});
    assert.ok(text.endsWith('#t\n> '),text);assert.doesNotMatch(text,/error:/u);
    assert.equal(text.match(/synth-once:/gu)?.length,1,text);
    assert.equal(backend.events.filter(e=>e.kind==='start').length,1,text);
    assert.equal(backend.voices.size,0);
  }
});
await check('seeded examples quiet load and explicit run in both evaluators', async () => {
  const source=readFileSync(new URL('../docs/examples/audio-seeded.lisp',import.meta.url),'utf8');
  const play=readFileSync(new URL('../docs/examples/audio-seeded-play.lisp',import.meta.url),'utf8');
  for(const compiled of [false,true]) {
    const text=await typeLines(['(load "/tmp/seeded.lisp")','(load "/tmp/play.lisp")',
      '(run-file "/tmp/seeded.lisp")','(run-file "/tmp/play.lisp")'],{
      compiled,boot:true,lib:true,files:{'/tmp/seeded.lisp':source,'/tmp/play.lisp':play}});
    assert.equal(text.match(/\(8000 800 1\/10\)/gu)?.length,1,text);
    assert.equal(text.match(/Sound is not ready; nothing played\./gu)?.length,1,text);
    assert.doesNotMatch(text,/error:/u);
  }
});
await check('headless seeded CLI exact stdout and stderr without audio device', () => {
  const result=spawnSync(process.execPath,['bin/wdos.mjs','docs/examples/audio-seeded.lisp'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'(8000 800 1/10)\n');assert.equal(result.stderr,'');
});
report();
