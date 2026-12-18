import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appPath, appArguments, appScript } from '../../src/app/bundle.js';

test('application schema selects source manifests, not encoded bundles or arbitrary JSON', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const contribution = manifest.contributes.jsonValidation.find(item => item.url === './schemas/application.schema.json');
  assert.equal(contribution.fileMatch, '*.app.json');
  const schema = JSON.parse(readFileSync(new URL('../schemas/application.schema.json', import.meta.url)));
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['format', 'name', 'version', 'entry', 'files']);
  assert.equal(schema.properties.files.maxItems, 512);
  assert.equal(schema.properties.notices.maxItems, 64);
  const pattern = new RegExp(schema.definitions.path.pattern);
  for (const valid of ['main.lisp', 'App/init.lisp', 'dir/data.json', 'λ.lisp']) {
    assert.equal(pattern.test(valid), true, valid);
    assert.equal(appPath(valid), valid);
  }
  for (const invalid of ['../secret', './main.lisp', '.private', '/root', 'a//b', 'a/../b', 'a/.hidden', 'a\\b', 'a:b', 'a\nb'])
    assert.equal(pattern.test(invalid), false, invalid);
  // JSON Schema describes shape; authoritative UTF-8 and scalar bounds remain
  // core packager checks, never an invented JavaScript source scanner.
  assert.throws(() => appPath('λ'.repeat(121)), /240 UTF-8/);
  assert.throws(() => appPath('\ud800.lisp'), /Unicode/);
  assert.throws(() => appArguments(['\ud800']), /Unicode/);
  assert.throws(() => appScript('main.lisp', ['x'.repeat(65536)]), /64 KiB/);
});
