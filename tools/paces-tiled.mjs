/** Authoritative Track I11 strict subset tests, through both actual VMs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeLines } from './cog-transcripts.mjs';
import { check, group, report } from './paces-fixtures.mjs';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const inline = readFileSync(join(ROOT, 'tests/tiled/inline.tmx'), 'utf8');
const meadow = readFileSync(join(ROOT, 'tools/fixtures/xml/tiled-meadow.tmx'), 'utf8');
const tsx = readFileSync(join(ROOT, 'tools/fixtures/xml/meadow.tsx'), 'utf8');
const files = {
  '/home/Maps/Inline.tmx': inline,
  '/home/Maps/Meadow.tmx': meadow,
  '/home/Maps/meadow.tsx': tsx,
};
/** @param {string[]} expressions @param {boolean} compiled @param {Record<string,string>} [extra] */
async function values(expressions, compiled, extra = {}) {
  const vfs = createRoot();
  const seeded = seedRoot(vfs, [
    ...COG_LIBRARY.map(path => /** @type {[string,string]} */([`/${path}`, readFileSync(join(ROOT, path), 'utf8')])),
    ...Object.entries({ ...files, ...extra }),
  ]);
  assert.equal(seeded.failed, 0);
  const makeView = vfs.userView.bind(vfs);
  /** @type {Set<number>} */ const live = new Set();
  let opens = 0, closes = 0, writes = 0, leaks = 0, devices = 0;
  vfs.userView = options => {
    const view = makeView(options);
    const open = view.open.bind(view), close = view.close.bind(view);
    view.open = (path, flags) => {
      if (path.startsWith('/dev/') && !['/dev/console','/dev/tty'].includes(path)) devices++;
      if (path.startsWith('/home/')) {
        if (flags & (2|4|8)) writes++;
        if (live.size !== 0) leaks++;
        assert.equal(flags & (2|4|8), 0, 'parse must never open content for writing');
        assert.equal(live.size, 0, 'previous TMX/TSX port must close before next file open');
      }
      const fd = open(path, flags);
      if (path.startsWith('/home/') && typeof fd === 'number' && fd >= 0) { live.add(fd); opens++; }
      return fd;
    };
    view.close = fd => {
      if (live.delete(fd)) closes++;
      return close(fd);
    };
    return view;
  };
  // A final read detects a port leaked by the preceding error before Host teardown.
  seedRoot(vfs, [['/home/probe.tmx', doc(layer)]]);
  const printed = await typeLines(["(require 'tiled)", "(define m #f)", "(define before #f)", ...expressions.map(e =>
    `(begin (display "\u0002") (write (guard (e (#t (list 'error (error-object-message e)))) ${e})) (display "\u0001"))`),
    '(begin (tiled-load "/home/probe.tmx") #f)'],
    { compiled, vfs });
  assert.equal(live.size, 0);
  assert.equal(opens, closes);
  assert.equal(writes, 0, 'parse must not attempt content writes');
  assert.equal(leaks, 0, 'parse must close before a subsequent open, including after refusal');
  assert.equal(devices, 0, 'parse must not attempt device/network opens');
  const parts = printed.split('\u0001').slice(0, -1).map(p => p.slice(p.indexOf('\u0002') + 1));
  assert.equal(parts.length, expressions.length, printed);
  return parts;
}
/** @param {string} text */
const parse = text => `(string->tiled ${JSON.stringify(text)})`;
/** @param {string} body @param {string} [attrs] @param {string} [set] */
const doc = (body, attrs = '', set = "<tileset firstgid='7' tilewidth='16' tileheight='16' tilecount='4' columns='4'><image source='Atlas.svg' width='64' height='16'/></tileset>") =>
  `<map orientation='orthogonal' width='3' height='2' tilewidth='16' tileheight='16' ${attrs}>${set}${body}</map>`;
const layer = "<layer id='1' width='3' height='2'><data encoding='csv'>0,7,10,8,9,7</data></layer>";
/** @param {string[]} texts @param {boolean} compiled */
async function refused(texts, compiled) {
  const extra = Object.fromEntries(texts.map((text, i) => [`/home/refuse-${i}.tmx`, text]));
  const got = await values(texts.map((_, i) => `(tiled-load "/home/refuse-${i}.tmx")`), compiled, extra);
  for (let i = 0; i < got.length; i++) assert.match(/** @type {string} */(got[i]), /^\(error /u, texts[i]);
}

group('Tiled strict data subset');
await check('I11: optional library and guarded example are inventoried, not boot-loaded', () => {
  assert.ok(COG_LIBRARY.includes('lib/tiled.lisp'));
  assert.match(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), /'\.\/lib\/tiled\.lisp'/u);
  assert.doesNotMatch(readFileSync(join(ROOT, 'src/cog/programs.js'), 'utf8'), /require 'tiled/u);
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`I11 ${vm}: standard orthogonal H/V/D flags preserve local ids and carry per-cell transforms`, async () => {
    const texts = Array.from({length: 8}, (_, flags) =>
      doc(layer.replace('0,7,10,8,9,7', `${flags * 536870912 + 9},7,10,8,9,7`)));
    const got = await values(texts.flatMap(text => [
      `(begin (set! m ${parse(text)}) (tiled-layer-matrix (car (tiled-ref m 'layers))))`,
      "(tiled-ref (car (tiled-ref m 'layers)) 'transforms)",
    ]), compiled);
    for (let flags = 0; flags < 8; flags++) {
      assert.equal(got[flags * 2], '#(#(2 0 3) #(1 2 0))');
      assert.equal(got[flags * 2 + 1], `#(#(${flags} 0 0) #(0 0 0))`);
    }
    await refused([
      doc(layer.replace('0,7,10,8,9,7', '268435465,7,10,8,9,7')),
      doc(layer.replace('0,7,10,8,9,7', '2684354566,7,10,8,9,7')),
      doc(layer.replace('0,7,10,8,9,7', '2684354571,7,10,8,9,7')),
      doc(layer.replace('0,7,10,8,9,7', '536870921,7,10,8,9,7'))
        .replaceAll("tileheight='16'", "tileheight='8'").replace("height='16'", "height='8'"),
    ], compiled);
  });
  await check(`I11 ${vm}: per-tile class and typed properties use local ids in inline and external sets`, async () => {
    const tile = "<tile id='1' class='water'><properties><property name='solid' type='bool' value='true'/><property name='depth' type='int' value='2'/></properties></tile>";
    const text = doc(layer).replace('</tileset>', `${tile}</tileset>`);
    const got = await values([
      `(tiled-ref (tiled-ref ${parse(text)} 'tileset) 'tiles)`,
      "(tiled-ref (tiled-ref (tiled-load \"/home/Maps/Meadow.tmx\") 'tileset) 'tiles)",
      `(tiled-ref (tiled-ref ${parse(doc(layer))} 'tileset) 'tiles)`,
    ], compiled, {'/home/Maps/meadow.tsx': tsx.replace('</tileset>', `${tile}</tileset>`)});
    const expected = '(((kind . tile) (id . 1) (class . "water") (properties ("solid" bool #t) ("depth" int 2))))';
    assert.equal(got[0], expected);
    assert.equal(got[1], expected);
    assert.equal(got[2], '()');
    await refused([
      ...['-1', '4', '1.5'].map(id => text.replace("id='1' class", `id='${id}' class`)),
      text.replace('</tileset>', `${tile}</tileset>`),
      text.replace("class='water'", "class='water' type='grass'"),
      text.replace("class='water'", "class='water' probability='0.5'"),
      text.replace("value='true'", "value='yes'"),
      text.replace('</tile>', '<objectgroup/></tile>'),
      text.replace('</tile>', '<animation/></tile>'),
      text.replace('</tile>', '<image source="one.svg"/></tile>'),
      text.replace('</properties>', "<property name='solid' type='bool' value='false'/></properties>"),
    ], compiled);
  });
  await check(`I11 ${vm}: quiet require, data API, CSV conversion, copied rectangular matrices, properties and objects`, async () => {
    const printed = await typeLines(["(require 'tiled)"], { compiled, lib: true });
    assert.equal(printed, '> > ');
    const quietExample = await typeLines(['(begin (load "/home/tiled-map.lisp") (if #f #f))'], {
      compiled, lib:true, files:{'/home/tiled-map.lisp':readFileSync(join(ROOT, 'docs/examples/tiled-map.lisp'), 'utf8')},
    });
    assert.equal(quietExample, '> > ');
    const got = await values([
      '(set! m (tiled-load "~/Maps/Inline.tmx"))',
      "(list (tiled-ref m 'kind) (tiled-ref m 'format) (tiled-ref m 'name) (tiled-ref m 'class))",
      "(tiled-ref m 'properties)",
      "(tiled-ref (tiled-ref m 'tileset) 'image)",
      "(tiled-layer-matrix (car (tiled-ref m 'layers)))",
      "(tiled-ref (cadr (tiled-ref m 'layers)) 'objects)",
      "(let* ((l (car (tiled-ref m 'layers))) (a (tiled-layer-matrix l))) (vector-set! (vector-ref a 0) 0 3) (tiled-layer-matrix l))",
      "(tiled-ref m 'missing 'fallback)",
      "(tiled-layer-matrix (cadr (tiled-ref m 'layers)))",
    ], compiled);
    assert.equal(got[1], '(map 1 "Clearing" "overworld")');
    assert.equal(got[2], '(("title" string "Meadow") ("level" int -2) ("speed" float 1.5) ("safe" bool #f))');
    assert.equal(got[3], '"/home/Art/Atlas.svg"');
    assert.equal(got[4], '#(#(#f 0 3) #(1 2 0))');
    assert.match(/** @type {string} */(got[5]), /\(class \. "portal"\).*destination.*\(x \. -1\.5\).*\(height \. 16\)/u);
    assert.equal(got[6], got[4]);
    assert.equal(got[7], 'fallback');
    assert.match(/** @type {string} */(got[8]), /^\(error /u);
    assert.equal((await values([
      '(map char->integer (string->list (tiled-ref (tiled-load "/home/utf8.tmx") \'name)))',
    ], compiled, {'/home/utf8.tmx': `<!--${' '.repeat(4091)}😀-->${doc(layer, "name='日本語😀'")}`}))[0], '(26085 26412 35486 128512)');
  });
  await check(`I11 ${vm}: external TSX relative to TMX, image relative to TSX, cwd preserved and missing references fail`, async () => {
    const got = await values([
      "(set! before (current-directory))",
      '(set! m (tiled-load "/home/Maps/Meadow.tmx"))',
      "(list (tiled-ref (tiled-ref m 'tileset) 'source) (tiled-ref (tiled-ref m 'tileset) 'image) (equal? before (current-directory)))",
      "(tiled-layer-matrix (car (tiled-ref m 'layers)))",
      parse(meadow),
      '(tiled-load "/home/missing.tmx")',
      '(tiled-load "/home/no-set.tmx")',
      '(tiled-load "/home/nested.tmx")',
    ], compiled, {
      '/home/no-set.tmx': meadow,
      '/home/nested.tmx': meadow.replace('meadow.tsx', 'nested.tsx'),
      '/home/nested.tsx': "<tileset source='another.tsx'/>",
    });
    assert.equal(got[2], '("/home/Maps/meadow.tsx" "/assets/images/jrpg-tiles.svg" #t)');
    assert.equal(got[3], '#(#(0 0 1 0) #(0 2 0 0) #(1 0 0 3))');
    for (const value of got.slice(4)) assert.match(value, /^\(error /u);
    assert.deepEqual(await values([
      '(begin (change-directory "/home") (tiled-ref (tiled-load "Maps/Inline.tmx") \'source))',
      '(current-directory)',
      '(tiled-load "/dev/null")',
      '(tiled-load "/home/../dev/net/example.invalid/map")',
      '(tiled-load (string-append "/home/x" (string (integer->char 0))))',
      '(tiled-load (string-append "/home/" (string (integer->char 55296))))',
    ], compiled).then(parts => parts.map((p,i) => i > 1 ? p.startsWith('(error ') : p)),
      ['"/home/Maps/Inline.tmx"', '"/home"', true, true, true, true]);
  });
  await check(`I11 ${vm}: unsupported visible features and malformed CSV/GIDs are never silently accepted`, async () => {
    await refused([
      doc(layer).replace('orthogonal', 'isometric'),
      doc(layer, "renderorder='left-up'"),
      doc(layer, "infinite='1'"),
      doc(layer).replace("encoding='csv'", "encoding='base64'"),
      doc(layer).replace("encoding='csv'", "encoding='csv' compression='gzip'"),
      ...['268435456', '536870912', '1073741824', '2147483648', '4294967295', '6', '11', '-1', '1.5', '', '0,'].map(g => doc(layer.replace('0,7,10,8,9,7', `${g},7,10,8,9,7`))),
      doc(layer.replace('0,7,10,8,9,7', '0,7')),
      doc(layer.replace('0,7,10,8,9,7', '0,7,10,8,9,7,')),
      doc(layer.replace("width='3'", "width='2'")),
      doc(layer.replace("<data encoding='csv'>", "<data encoding='csv'><chunk/>")),
      ...["offsetx='1'", "opacity='0.5'", "visible='0'", "parallaxx='2'", "tintcolor='#fff'"].map(a => doc(layer.replace("id='1'", `id='1' ${a}`))),
      doc(layer + '<group/>'), doc(layer + '<imagelayer/>'),
      doc(layer + "<tileset firstgid='11'/>"),
      ...['ellipse', 'point', 'polygon', 'polyline', 'text'].map(s => doc(`<objectgroup id='1'><object id='1'><${s}/></object></objectgroup>`)),
      ...["rotation='90'", "gid='7'", "template='x.tx'", "visible='0'"].map(a => doc(`<objectgroup id='1'><object id='1' ${a}/></objectgroup>`)),
      doc("<objectgroup id='1'><object id='1'/><object id='1'/></objectgroup>"),
      doc(layer + layer),
      '<map>', '<map xmlns="urn:wrong"/>',
      '<!DOCTYPE map [<!ENTITY x SYSTEM "https://example.invalid/">]><map/>',
    ], compiled);
  });
  await check(`I11 ${vm}: atlas metadata, properties, path safety and bounds validate explicitly`, async () => {
    const base = doc(layer);
    await refused([
      ...["spacing='1'", "margin='1'"].map(a => base.replace("firstgid='7'", `firstgid='7' ${a}`)),
      base.replace("tilecount='4'", "tilecount='3'"), base.replace("columns='4'", "columns='3'"),
      base.replace("width='64'", "width='65'"), base.replace("height='16'", "height='17'"),
      base.replace("firstgid='7'", "firstgid='0'"), base.replace("firstgid='7'", "firstgid='268435454'"),
      base.replace('</tileset>', "<tile id='0'><animation/></tile></tileset>"),
      base.replace('</tileset>', "<image source='other.svg' width='64' height='16'/></tileset>"),
      base.replace("<image source='Atlas.svg' width='64' height='16'/>", "<tile id='0'><image source='one.svg'/></tile>"),
      ...['file', 'object', 'color', 'class'].map(t => doc(`<properties><property name='a' type='${t}' value='1'/></properties>`)),
      ...['#x10', '1/2', '+nan.0', '1e2', '2147483648'].map(v => doc(`<properties><property name='a' type='int' value='${v}'/></properties>`)),
      ...['1/2', '1e2', '+nan.0', '1048577'].map(v => doc(`<properties><property name='a' type='float' value='${v}'/></properties>`)),
      doc("<objectgroup id='1'><object id='1' width='-1'/></objectgroup>"),
      doc("<objectgroup id='1'><object id='1' x='1048577'/></objectgroup>"),
      doc("<properties><property name='a' type='bool' value='1'/></properties>"),
      doc("<properties><property name='a'/><property name='a'/></properties>"),
      doc(`<properties><property name='a' value='${'x'.repeat(2049)}'/></properties>`),
      doc(`<properties>${Array.from({length:65}, (_,i) => `<property name='a${i}'/>`).join('')}</properties>`),
      ...['/dev/console', '../dev/net/a', '/home/../dev/null', 'C:/Atlas.svg', '//server/a', 'https://x/a', 'a?b', 'a#b', 'a\\b', `a${String.fromCharCode(0)}b`, 'a'.repeat(256)].map(p => base.replace("source='Atlas.svg'", `source='${p}'`)),
      base.replace("width='3'", "width='4097'"),
      base.replace("width='3'", "width='4096'").replace("height='2'", "height='5'"),
      doc(Array.from({length:33}, (_,i) => layer.replace("id='1'", `id='${i+1}'`)).join('')),
      doc(`<objectgroup id='1'>${Array.from({length:257}, (_,i) => `<object id='${i+1}'/>`).join('')}</objectgroup>`),
    ], compiled);
    const got = await values([
      `(tiled-ref (tiled-ref ${parse(base.replace("source='Atlas.svg'", "source='~/Art/Atlas.svg'"))} 'tileset) 'image)`,
      `(tiled-ref (tiled-ref ${parse(base.replace("source='Atlas.svg'", "source='./A/../Art/~literal.svg'"))} 'tileset) 'image)`,
    ], compiled);
    assert.equal(got[0], '"/home/Art/Atlas.svg"');
    assert.equal(got[1], '"/Art/~literal.svg"');
  });
  await check(`I11 ${vm}: read/close refusals propagate, strict UTF8 errors unwind binary ports, no writes or graphics`, async () => {
    for (const mode of ['read', 'close', 'utf8']) {
      const vfs = createRoot();
      assert.equal(seedRoot(vfs, [
        ...COG_LIBRARY.map(path => /** @type {[string,string]} */([`/${path}`, readFileSync(join(ROOT, path), 'utf8')])),
        ['/home/fault.tmx', doc(layer)],
      ]).failed, 0);
      if (mode === 'utf8') {
        const fd = vfs.open('/home/fault.tmx', 14);
        assert.equal(typeof fd, 'number');
        const handle = /** @type {number} */(fd);
        vfs.write(handle, new Uint8Array([0xED,0xA0,0x80])); // UTF8 surrogate, never replacement text.
        vfs.close(handle);
      }
      const makeView = vfs.userView.bind(vfs);
      let faultFd = -1, triggered = false, closeAttempts = 0;
      vfs.userView = options => {
        const view = makeView(options), open = view.open.bind(view), read = view.read.bind(view), close = view.close.bind(view);
        view.open = (path, flags) => {
          const fd = open(path, flags);
          if (path === '/home/fault.tmx') {
            assert.equal(flags, 1, 'read only');
            assert.equal(typeof fd, 'number');
            faultFd = /** @type {number} */(fd);
          }
          return fd;
        };
        view.read = (fd, bytes) => {
          if (fd === faultFd) {
            assert.ok(bytes.length <= 4096);
            if (mode === 'read' && !triggered) { triggered = true; return -7; }
          }
          return read(fd, bytes);
        };
        view.close = fd => {
          if (fd === faultFd) {
            closeAttempts++;
            if (mode === 'close' && !triggered) { triggered = true; return -7; }
          }
          return close(fd);
        };
        return view;
      };
      const printed = await typeLines(["(require 'tiled)",
        '(write (guard (e (#t (list \'refused (error-object-message e)))) (tiled-load "/home/fault.tmx")))',
        '(+ 2 3)'], {compiled, vfs});
      assert.match(printed, /\(refused /u, `${mode}: ${printed}`);
      assert.match(printed, /> 5\n/u, printed);
      assert.ok(closeAttempts > 0, 'unwind must attempt close');
      if (mode !== 'utf8') assert.ok(triggered, 'fault actually reached');
      else assert.match(printed, /invalid UTF8 scalar/u);
    }
  });
  await check(`I11 ${vm}: inclusive metadata/object/property/layer limits and harmless editor metadata`, async () => {
    const atProperties = doc(`<properties>${Array.from({length:64}, (_,i) => `<property name='p${i}' value='${i === 0 ? 'x'.repeat(2048) : ''}'/>`).join('')}</properties>`);
    const atObjects = doc(`<objectgroup id='1'>${Array.from({length:256}, (_,i) => `<object id='${i+1}'/>`).join('')}</objectgroup>`);
    const atLayers = doc(Array.from({length:32}, (_,i) => layer.replace("id='1'", `id='${i+1}'`)).join(''));
    const got = await values([
      "(length (tiled-ref (tiled-load \"/home/props.tmx\") 'properties))",
      "(length (tiled-ref (car (tiled-ref (tiled-load \"/home/objects.tmx\") 'layers)) 'objects))",
      "(length (tiled-ref (tiled-load \"/home/layers.tmx\") 'layers))",
      `(tiled-ref ${parse(doc(layer, "version='1.10' tiledversion='1.10.2' nextlayerid='3' nextobjectid='10'")
        .replace('</map>', "<editorsettings><chunksize width='16' height='16'/><export target='out.json' format='json'/></editorsettings></map>"))} 'height)`,
      `(tiled-ref (tiled-ref ${parse(doc(layer).replace("tilecount='4'", "tilecount='16384'").replace("columns='4'", "columns='128'")
        .replace("width='64'", "width='2048'").replace("height='16'/>", "height='2048'/>"))} 'tileset) 'tilecount)`,
      `(tiled-ref ${parse(doc(layer, `name='${'N'.repeat(256)}'`))} 'name)`,
    ], compiled, {'/home/props.tmx':atProperties, '/home/objects.tmx':atObjects, '/home/layers.tmx':atLayers});
    assert.equal(got[0], '64');
    assert.equal(got[1], '256');
    assert.equal(got[2], '32');
    assert.equal(got[3], '2');
    assert.equal(got[4], '16384');
    assert.equal(got[5], JSON.stringify('N'.repeat(256)));
  });
}
await check('I11 compiled: normalized Tiled data survives a session image without live resources', async () => {
  const printed = await typeLines(["(require 'tiled)", '(define m (tiled-load "/home/inline.tmx"))',
    '(save "/tmp/tiled.wdimg")', '(set! m #f)', '(restore "/tmp/tiled.wdimg")',
    "(tiled-layer-matrix (car (tiled-ref m 'layers)))"],
    {compiled:true, boot:true, lib:true, files:{'/home/inline.tmx':inline}});
  assert.doesNotMatch(printed, /error:/u, printed);
  assert.match(printed, /#\(#\(#f 0 3\) #\(1 2 0\)\)/u, printed);
});
await check('I11 compiled: at/over text, axis and total-cell bounds without increasing VM budgets', async () => {
  const large = (/** @type {number} */ w, /** @type {number} */ h, copies = 1) =>
    doc(Array.from({length:copies}, (_,i) => `<layer id='${i+1}' width='${w}' height='${h}'><data encoding='csv'>${Array(w*h).fill('7').join(',')}</data></layer>`).join(''))
      .replace("width='3'", `width='${w}'`).replace("height='2'", `height='${h}'`);
  const atCells = large(4096, 4);
  const atText = doc(layer) + ' '.repeat(262144 - doc(layer).length);
  const got = await values([
    "(tiled-ref (tiled-load \"/home/cells.tmx\") 'width)",
    "(tiled-ref (tiled-load \"/home/text.tmx\") 'height)",
    '(tiled-load "/home/over-text.tmx")',
    '(tiled-load "/home/over-cells.tmx")',
    '(tiled-load "/home/over-total.tmx")',
  ], true, {
    '/home/cells.tmx': atCells, '/home/text.tmx': atText, '/home/over-text.tmx': atText + ' ',
    '/home/over-cells.tmx': large(4096, 5), '/home/over-total.tmx': large(4096, 4, 2),
  });
  assert.equal(got[0], '4096');
  assert.equal(got[1], '2');
  assert.match(/** @type {string} */(got[2]), /file exceeds262144/u);
  assert.match(/** @type {string} */(got[3]), /map\/layer bounds/u);
  assert.match(/** @type {string} */(got[4]), /total cells exceed16384/u);
});
report();
