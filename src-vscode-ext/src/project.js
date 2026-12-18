'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const PROJECT_FILE = 'wdos.project.json';
const PROFILES = Object.freeze({
  interactive: Object.freeze({ initialization: 'home', writableHome: true, lifetime: 'persistent', mount: '/home', debugger: true }),
  'clean-test': Object.freeze({ initialization: 'none', writableHome: false, lifetime: 'fresh', mount: '/home', debugger: false }),
  'packaged-application': Object.freeze({ initialization: 'none', writableHome: false, lifetime: 'fresh', mount: '/app', debugger: false }),
});
const inside = (root, file) => {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
};
function relativeName(value, name, dot = false) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /[\x00-\x1f\x7f\\:]/.test(value)
    || value.startsWith('/') || value.split('/').some(part => !part || part === '..' || part === '.' && !(dot && value === '.')))
    throw new Error(name + ' must be a canonical relative path');
  if ([...value].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff))
    throw new Error(name + ' must contain valid Unicode scalars');
  return value;
}
function fields(value, allowed, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new Error('Invalid/unknown ' + name + ' field');
}
function patterns(value, fallback, name) {
  if (value === undefined) value = fallback;
  if (!Array.isArray(value) || value.length > 128) throw new Error(name + ' must be at most 128 relative patterns');
  return value.map(pattern => relativeName(pattern, name));
}
function matchPattern(name, pattern) {
  const parts = pattern.split('/');
  const expression = parts.map((part, i) => part === '**' ? i === parts.length - 1 ? '.*' : '(?:[^/]+/)*'
    : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
      + (i === parts.length - 1 ? '' : '/')).join('');
  return new RegExp('^' + expression + '$').test(name);
}
function normalizeProject(input, workspace, fallbackRuntime) {
  fields(input, ['format', 'sourceRoot', 'runtimeRoot', 'applications', 'testRunners', 'testSuites', 'inventory'], 'project');
  if (input.format !== 1) throw new Error('wdos project format must be 1');
  workspace = path.resolve(workspace);
  const sourceRoot = path.resolve(workspace, relativeName(input.sourceRoot === undefined ? '.' : input.sourceRoot, 'sourceRoot', true));
  if (!inside(workspace, sourceRoot)) throw new Error('sourceRoot escapes the workspace');
  if (input.runtimeRoot !== undefined && (typeof input.runtimeRoot !== 'string' || !input.runtimeRoot || /[\x00-\x1f]/.test(input.runtimeRoot)))
    throw new Error('runtimeRoot must name an explicit trusted runtime directory');
  if (typeof input.runtimeRoot === 'string' && [...input.runtimeRoot].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff))
    throw new Error('runtimeRoot must contain valid Unicode scalars');
  const runtimeRoot = input.runtimeRoot ? path.resolve(workspace, input.runtimeRoot) : fallbackRuntime ? path.resolve(workspace, fallbackRuntime) : undefined;
  const inventory = input.inventory === undefined ? {} : input.inventory;
  fields(inventory, ['code', 'fixtures', 'data'], 'inventory');
  const roles = {
    code: patterns(inventory.code, ['**/*.lisp'], 'code inventory'),
    fixtures: patterns(inventory.fixtures, ['**/tests/**', '**/test/**', '**/*fixtures*'], 'fixture inventory'),
    data: patterns(inventory.data, ['**/data/**'], 'data inventory'),
  };
  const apps = input.applications === undefined ? [] : input.applications;
  if (!Array.isArray(apps) || apps.length > 64) throw new Error('applications must be at most 64 named entries');
  const seen = new Set();
  const applications = apps.map(app => {
    fields(app, ['name', 'entry', 'profile', 'args', 'bundle'], 'application');
    if (typeof app.name !== 'string' || !app.name.trim() || app.name.length > 80 || /[\x00-\x1f\x7f]/.test(app.name) || seen.has(app.name))
      throw new Error('Application names must be unique non-empty strings');
    seen.add(app.name);
    const profile = app.profile === undefined ? 'interactive' : app.profile;
    if (!Object.hasOwn(PROFILES, profile)) throw new Error('Unknown execution profile');
    const args = app.args === undefined ? [] : app.args;
    if (!Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string')
      || Buffer.byteLength(JSON.stringify(args)) > 65536) throw new Error('Application arguments must be at most 128 strings / 64 KiB');
    if (args.some(arg => [...arg].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff)))
      throw new Error('Application arguments must contain valid Unicode scalars');
    const entry = relativeName(app.entry, 'application entry', true);
    const bundle = app.bundle === undefined ? undefined : relativeName(app.bundle, 'application bundle');
    if (args.length && profile !== 'clean-test') throw new Error('Arguments require clean-test; interactive run-file is path-only and packaged arguments belong to the bundle');
    if (profile === 'packaged-application' && !bundle) throw new Error('Packaged applications require an existing application.json bundle');
    return { name: app.name, entry, profile, args: [...args], bundle };
  });
  const testRunners = input.testRunners === undefined ? [] : input.testRunners;
  if (!Array.isArray(testRunners) || testRunners.length > 64) throw new Error('testRunners must be at most 64 entries');
  const suites = input.testSuites === undefined ? [] : input.testSuites;
  if (!Array.isArray(suites) || suites.length > 128) throw new Error('testSuites must be at most 128 entries');
  const suiteNames = new Set();
  const testSuites = suites.map(suite => {
    fields(suite, ['name', 'runner', 'args', 'vm', 'files', 'timeoutMs'], 'test suite');
    if (typeof suite.name !== 'string' || !suite.name.trim() || suite.name.length > 80 ||
        /[\x00-\x1f\x7f]/.test(suite.name) || suiteNames.has(suite.name))
      throw new Error('Test suite names must be unique non-empty strings');
    suiteNames.add(suite.name);
    const runner = relativeName(suite.runner, 'suite runner');
    if (!/\.(mjs|cjs|js)$/.test(runner)) throw new Error('Suite runner must be an explicit Node JavaScript file');
    const vm = suite.vm ?? 'host';
    if (!['compiled', 'reference', 'mixed', 'host'].includes(vm)) throw new Error('Unknown test suite VM');
    const args = suite.args ?? [];
    if (!Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' ||
        arg.includes('\0') || [...arg].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff)) ||
        Buffer.byteLength(JSON.stringify(args)) > 65536) throw new Error('Suite arguments must be at most 128 scalar strings / 64 KiB');
    const files = suite.files ?? [];
    if (!Array.isArray(files) || files.length > 256) throw new Error('Suite files must be at most 256 explicit paths');
    const timeoutMs = suite.timeoutMs ?? 120000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000) throw new Error('Suite timeout must be 1000..3600000 milliseconds');
    return { name: suite.name, runner, vm, args: [...args],
      files: [...new Set([runner, ...files.map(file => relativeName(file, 'suite file'))])], timeoutMs };
  });
  return { format: 1, workspace, sourceRoot, runtimeRoot, applications,
    testSuites,
    testRunners: testRunners.map(file => relativeName(file, 'test runner')), inventory: roles,
    configured: true, fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
}
function loadProject(workspace, fallbackRuntime, file = PROJECT_FILE) {
  relativeName(file, 'project file');
  workspace = path.resolve(workspace);
  const target = path.resolve(workspace, file);
  let stat;
  try { stat = fs.lstatSync(target); }
  catch (error) {
    if (error.code === 'ENOENT') return { ...normalizeProject({ format: 1 }, workspace, fallbackRuntime), configured: false, file: target };
    throw error;
  }
  let current = workspace;
  for (const part of ['', ...file.split('/')]) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Project configuration symlinks are refused');
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Project configuration must be a regular JSON file of at most 64 KiB');
  const text = fs.readFileSync(target);
  if (text.length > 65536) throw new Error('Project configuration exceeds 64 KiB');
  return { ...normalizeProject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(text)), workspace, fallbackRuntime), file: target };
}
function roleFor(project, file) {
  for (const role of ['data', 'fixtures', 'code']) if (project.inventory[role].some(pattern => matchPattern(file, pattern))) return role;
  return 'other';
}
function packageFor(project, file) {
  return project.applications.filter(app => file === app.entry || app.entry === '.' || file.startsWith(app.entry + '/'))
    .sort((a, b) => b.entry.length - a.entry.length)[0]?.name ?? file.split('/').slice(0, 2).join('/');
}
module.exports = { PROJECT_FILE, PROFILES, loadProject, normalizeProject, roleFor, packageFor, matchPattern, inside };
