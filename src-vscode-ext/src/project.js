'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { cacheConfiguration } = require('./preview-cache-config.js');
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
  fields(input, ['format', 'sourceRoot', 'runtimeRoot', 'applications', 'testRunners', 'testSuites', 'benchmarks', 'packages', 'publishers', 'inventory', 'previewCache'], 'project');
  if (input.format !== 1) throw new Error('wdos project format must be 1');
  const previewCache = cacheConfiguration(input.previewCache);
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
  const normalizeRuns = (suites, benchmark) => {
    if (!Array.isArray(suites) || suites.length > 128) throw new Error('Configured runs must be at most 128 entries');
    const suiteNames = new Set();
    return suites.map(suite => {
    fields(suite, ['name', 'runner', 'args', 'vm', 'files', 'timeoutMs',
      ...(!benchmark ? ['unsupportedReason'] : []),
      ...(benchmark ? ['workload', 'methodology', 'report', 'measurements'] : [])], 'configured run');
    if (typeof suite.name !== 'string' || !suite.name.trim() || suite.name.length > 80 ||
        /[\x00-\x1f\x7f]/.test(suite.name) || suiteNames.has(suite.name))
      throw new Error('Test suite names must be unique non-empty strings');
    suiteNames.add(suite.name);
    const runner = relativeName(suite.runner, 'suite runner');
    if (!/\.(mjs|cjs|js)$/.test(runner)) throw new Error('Suite runner must be an explicit Node JavaScript file');
    const vm = suite.vm === undefined ? 'host' : suite.vm;
    if (!['compiled', 'reference', 'mixed', 'host'].includes(vm)) throw new Error('Unknown test suite VM');
    const args = suite.args === undefined ? [] : suite.args;
    if (!Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' ||
        arg.includes('\0') || [...arg].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff)) ||
        Buffer.byteLength(JSON.stringify(args)) > 65536) throw new Error('Suite arguments must be at most 128 scalar strings / 64 KiB');
    const files = suite.files === undefined ? [] : suite.files;
    if (!Array.isArray(files) || files.length > 256) throw new Error('Suite files must be at most 256 explicit paths');
    const timeoutMs = suite.timeoutMs === undefined ? 120000 : suite.timeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000) throw new Error('Suite timeout must be 1000..3600000 milliseconds');
    const result = { name: suite.name, runner, vm, args: [...args],
      files: [...new Set([runner, ...files.map(file => relativeName(file, 'suite file'))])], timeoutMs };
    if (suite.unsupportedReason !== undefined) {
      const reason = suite.unsupportedReason;
      if (typeof reason !== 'string' || !reason.trim() || reason.length > 512 || /[\x00-\x1f\x7f]/.test(reason) ||
          [...reason].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff))
        throw new Error('Unsupported reason must be bounded scalar text');
      result.unsupportedReason = reason;
    }
    if (benchmark) {
      const text = (value, label, limit) => {
        if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f\x7f]/.test(value) ||
            [...value].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff))
          throw new Error(label + ' must be bounded scalar text');
        return value;
      };
      result.kind = 'benchmark';
      result.workload = text(suite.workload, 'Benchmark workload', 256);
      result.methodology = text(suite.methodology, 'Benchmark methodology', 2048);
      if (suite.report !== undefined) {
        fields(suite.report, ['root', 'directoryPrefix', 'files'], 'benchmark report');
        const root = text(suite.report.root, 'Report root', 1024);
        if (!path.isAbsolute(root)) throw new Error('Benchmark report root must be an explicit absolute directory');
        const prefix = suite.report.directoryPrefix;
        if (typeof prefix !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(prefix))
          throw new Error('Report directoryPrefix must be a literal generated-directory prefix');
        const files = suite.report.files;
        if (!Array.isArray(files) || !files.length || files.length > 64) throw new Error('Report needs 1..64 explicit files');
        result.report = { root: path.resolve(root), directoryPrefix: prefix,
          files: [...new Set(files.map(file => relativeName(file, 'report file')))] };
      }
      const metrics = suite.measurements === undefined ? [] : suite.measurements;
      if (!Array.isArray(metrics) || metrics.length > 32) throw new Error('At most 32 benchmark measurements');
      const names = new Set();
      result.measurements = metrics.map(metric => {
        fields(metric, ['name', 'source', 'kind', 'prefix', 'field', 'unit', 'scope'], 'benchmark measurement');
        const name = text(metric.name, 'Measurement name', 80);
        if (names.has(name)) throw new Error('Measurement names must be unique');
        names.add(name);
        const source = metric.source === undefined ? 'stdout' : metric.source;
        if (!['stdout', 'stderr'].includes(source) &&
            !result.report?.files.some(file => source === 'report:' + file))
          throw new Error('Measurement source must be a stream or an explicitly listed report file');
        if (!['number', 'json-field', 'text'].includes(metric.kind)) throw new Error('Unknown measurement kind');
        const prefix = metric.prefix === undefined ? '' : metric.prefix;
        const prefixes = Array.isArray(prefix) ? prefix : [prefix];
        if (!prefixes.length || prefixes.length > 8 || prefixes.some(prefix => typeof prefix !== 'string' ||
            prefix.length > 256 || /[\x00-\x1f\x7f]/.test(prefix) ||
            [...prefix].some(char => char.codePointAt(0) >= 0xd800 && char.codePointAt(0) <= 0xdfff)))
          throw new Error('Measurement prefix must be bounded literal text');
        const field = metric.kind === 'json-field' ? text(metric.field, 'JSON field', 80) : undefined;
        return { name, source, kind: metric.kind, prefix, field,
          unit: text(metric.unit, 'Measurement unit', 80), scope: text(metric.scope, 'Measurement scope', 512) };
      });
    }
    return result;
  }); };
  const testSuites = normalizeRuns(input.testSuites === undefined ? [] : input.testSuites, false);
  const benchmarks = normalizeRuns(input.benchmarks === undefined ? [] : input.benchmarks, true);
  const packageNames = new Set(), configuredPackages = input.packages === undefined ? [] : input.packages;
  if (!Array.isArray(configuredPackages) || configuredPackages.length > 64) throw new Error('packages must be at most 64 entries');
  const packages = configuredPackages.map(entry => {
    fields(entry, ['name', 'manifest', 'manifestBase', 'outputRoot'], 'package');
    if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80 ||
        /[\x00-\x1f\x7f]/.test(entry.name) || packageNames.has(entry.name) ||
        [...entry.name].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff))
      throw new Error('Package names must be unique scalar text');
    packageNames.add(entry.name);
    const manifestBase = entry.manifestBase === undefined ? 'workspace' : entry.manifestBase;
    if (!['workspace', 'runtime'].includes(manifestBase)) throw new Error('Unknown package manifestBase');
    return { name: entry.name, manifest: relativeName(entry.manifest, 'package manifest'), manifestBase,
      outputRoot: relativeName(entry.outputRoot === undefined ? 'build/apps' : entry.outputRoot, 'package outputRoot', true) };
  });
  const configuredPublishers = input.publishers === undefined ? [] : input.publishers, publisherNames = new Set();
  if (!Array.isArray(configuredPublishers) || configuredPublishers.length > 64) throw new Error('publishers must be at most 64 entries');
  const publishers = configuredPublishers.map(entry => {
    fields(entry, ['name', 'runner', 'package', 'repository', 'appName', 'wait', 'timeoutMs'], 'publisher');
    if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80 ||
        /[\x00-\x1f\x7f]/.test(entry.name) || publisherNames.has(entry.name) ||
        [...entry.name].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff))
      throw new Error('Publisher names must be unique scalar text');
    publisherNames.add(entry.name);
    if (!packages.some(item => item.name === entry.package)) throw new Error('Publisher must select a configured package');
    if (typeof entry.repository !== 'string' || entry.repository.length > 180 ||
        !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9_.-]*$/i.test(entry.repository) ||
        entry.repository.includes('..') || entry.repository.endsWith('.git'))
      throw new Error('Publisher requires an explicit OWNER/REPO, never a URL or inferred remote');
    const appName = entry.appName;
    if (typeof appName !== 'string' || !appName.trim() || appName.length > 80 || /[/\\\x00-\x1f\x7f]/.test(appName))
      throw new Error('Publisher requires an explicit application name');
    const slug = appName.trim().toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(slug)) throw new Error('Publisher application name must form a safe ASCII URL component');
    const runner = relativeName(entry.runner, 'publisher runner');
    if (!runner.endsWith('.mjs')) throw new Error('Publisher runner must be an explicit standalone .mjs generic publisher');
    const wait = entry.wait === undefined ? false : entry.wait;
    const timeoutMs = entry.timeoutMs === undefined ? 900000 : entry.timeoutMs;
    if (typeof wait !== 'boolean' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900000)
      throw new Error('Publisher wait must be boolean; timeout must be 1000..900000 ms');
    return { name: entry.name, runner, package: entry.package, repository: entry.repository, appName, slug, wait, timeoutMs };
  });
  return { format: 1, workspace, sourceRoot, runtimeRoot, applications, previewCache,
    testSuites, benchmarks, packages, publishers,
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
