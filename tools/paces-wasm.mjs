/**
 * WebAssembly feature paces: the engine features the compiled runtime is built
 * on (`src/wasm/probe.js`, docs/runtime.md), probed in this Node.
 *
 * Node is the floor the paces and the compiler's own build run on, so every
 * needed feature must be here. JSPI is recorded, not required.
 *
 * Run by `npm run paces`.
 */

import assert from 'node:assert/strict';

import { FEATURES, missingLine, probe, stackDepth } from '../src/wasm/probe.js';
import { check, group, report } from './paces-fixtures.mjs';

group('wasm features');

const findings = probe();

for (const finding of findings.filter((f) => f.needed)) {
  const feature = FEATURES.find((f) => f.name === finding.name);
  await check(`${finding.name}: ${feature?.what}`, () => {
    assert.equal(finding.detail, '', `${finding.name} failed`);
    assert.equal(finding.ok, true);
  });
}

await check('nothing the compiled runtime needs is missing, so there is no missing line', () => {
  assert.equal(missingLine(findings), null);
});

await check('jspi is reported either way, and is not needed', () => {
  const jspi = findings.find((f) => f.name === 'jspi');
  assert.ok(jspi, 'jspi is probed');
  assert.equal(jspi.needed, false);
  assert.equal(typeof jspi.ok, 'boolean');
  console.log(`       jspi here: ${jspi.ok ? 'yes' : `no (${jspi.detail})`}`);
});

group('wasm features / the probe itself');

await check('a module the engine refuses is a finding with words, not an exception', () => {
  const found = probe([
    {
      name: 'bad',
      what: 'nothing',
      needed: true,
      run() {
        new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05]));
        return true;
      },
    },
    { name: 'wrong', what: 'nothing', needed: true, run: () => 'answered 3, not 4' },
    { name: 'optional', what: 'nothing', needed: false, run: () => 'absent' },
  ]);
  assert.deepEqual(
    found.map((f) => [f.name, f.ok]),
    [
      ['bad', false],
      ['wrong', false],
      ['optional', false],
    ],
  );
  assert.match(found[0]?.detail ?? '', /\S/u);
  const line = missingLine(found) ?? '';
  assert.match(line, /^this engine cannot run the compiled runtime: it lacks bad \(.+\), wrong \(answered 3, not 4\)$/u);
  assert.doesNotMatch(line, /optional/u, 'a feature that is not needed is not named');
});

await check('the tail-call probe cannot pass by luck: plain recursion stops far short of its million calls', () => {
  const depth = stackDepth();
  console.log(`       non-tail Wasm recursion here: ${depth} calls deep`);
  assert.ok(depth > 1000, `recursion stopped at ${depth}`);
  assert.ok(depth < 1_000_000, `recursion reached ${depth}, so a million tail calls prove nothing`);
});

report();
