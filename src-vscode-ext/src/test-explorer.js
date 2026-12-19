'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { SuiteQueue } = require('./test-execution');

function registerTestExplorer({ vscode, context, projectFor, nodePath, trusted, log, busy = () => false }) {
  const controller = vscode.tests.createTestController('wdos.suites', 'wdos configured suites');
  const queue = new SuiteQueue(), entries = new Map(), latest = new Map(), benchmarkEntries = new Map(), benchmarkLatest = new Map();
  let closed = false, active = 0, current;
  let idle = Promise.resolve(), resolveIdle;
  async function refresh() {
    if (closed || active) return;
    controller.items.replace([]); entries.clear(); benchmarkEntries.clear();
    if (!vscode.workspace.isTrusted) return;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      try {
        const project = projectFor(folder.uri);
        for (const suite of project?.benchmarks ?? []) benchmarkEntries.set(folder.uri.toString() + ':' + suite.name,
          { project, suite, folder });
        if (!project?.testSuites.length) continue;
        const root = controller.createTestItem(folder.uri.toString(), folder.name, folder.uri);
        for (const suite of project.testSuites) {
          const id = root.id + ':' + suite.name;
          const item = controller.createTestItem(id, suite.name + ' [' + suite.vm + ']',
            vscode.Uri.file(path.resolve(project.workspace, suite.runner)));
          item.description = suite.unsupportedReason ? 'Unsupported: ' + suite.unsupportedReason
            : suite.vm === 'mixed' ? 'Combined runner; see separate evaluator evidence' : 'Explicit ' + suite.vm + ' runner';
          root.children.add(item); entries.set(id, { project, suite, item, folder });
        }
        controller.items.add(root);
      } catch (error) { log('Test discovery: ' + error.message); }
    }
  }
  async function run(request, token) {
    if (!trusted() || closed) return;
    if (active || busy()) throw new Error('A wdos execution request is already active; cancel it before starting another');
    const chosen = new Map(), excluded = new Set();
    const collect = (item, destination) => {
      if (entries.has(item.id)) destination.set(item.id, entries.get(item.id));
      else item.children.forEach(child => collect(child, destination));
    };
    const omitted = new Map();
    for (const item of request.exclude ?? []) collect(item, omitted);
    for (const id of omitted.keys()) excluded.add(id);
    if (request.include) for (const item of request.include) collect(item, chosen);
    else controller.items.forEach(item => collect(item, chosen));
    for (const id of excluded) chosen.delete(id);
    const testRun = controller.createTestRun(request);
    const cancellation = new AbortController();
    current = cancellation;
    const subscription = token.onCancellationRequested(() => cancellation.abort());
    if (token.isCancellationRequested) cancellation.abort();
    active++;
    idle = new Promise(resolve => { resolveIdle = resolve; });
    try {
      for (const { item } of chosen.values()) testRun.enqueued(item);
      for (const entry of chosen.values()) {
        const { project, suite, item, folder } = entry;
        if (cancellation.signal.aborted || closed) { testRun.skipped(item); continue; }
        testRun.started(item);
        try {
          const key = crypto.createHash('sha256').update(project.workspace).digest('hex').slice(0, 16);
          const storage = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'test-runs', key);
          const record = await queue.run({ project, suite, nodePath: nodePath(folder.uri), storage,
            signal: cancellation.signal, onOutput: ({ category, text }) => {
              // Strip controls; output cannot inject terminal/chrome instructions.
              testRun.appendOutput(('[' + category + '] ' + text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '?').replace(/\r?\n/g, '\r\n'), undefined, item);
            } });
          latest.set(item.id, record);
          if (latest.size > 128) latest.delete(latest.keys().next().value);
          testRun.appendOutput('\r\n' + record.message + '\r\nArtifact: ' + (record.directory ?? 'none') +
            '\r\nRuntime: ' + (record.runtime ?? 'unavailable') + '\r\n', undefined, item);
          if (record.outcome === 'passed') testRun.passed(item, record.wallMs);
          else if (record.outcome === 'cancelled' || record.outcome === 'unsupported') {
            testRun.skipped(item);
            testRun.appendOutput(record.outcome === 'unsupported'
              ? 'Unsupported host case (not a passing test): ' + record.message + '\r\n'
              : 'Explicit cancellation (not a passing test).\r\n', undefined, item);
          } else {
            const message = new vscode.TestMessage(record.message);
            if (record.location) message.location = new vscode.Location(vscode.Uri.file(record.location.file),
              new vscode.Position(record.location.line, record.location.column));
            testRun.failed(item, message, record.wallMs);
          }
        } catch (error) { testRun.errored(item, new vscode.TestMessage(error.message)); }
      }
    } finally { active--; current = null; subscription.dispose(); testRun.end(); resolveIdle(); }
  }
  controller.resolveHandler = () => refresh();
  controller.refreshHandler = () => refresh();
  controller.createRunProfile('Run configured suites', vscode.TestRunProfileKind.Run, run, true);
  const manager = {
    refresh,
    cancel: () => current?.abort(),
    async runConfigured(names) {
      if (names !== undefined && (!Array.isArray(names) || names.length > 128 || names.some(name => typeof name !== 'string')))
        throw new Error('Select at most 128 configured suite names');
      if (!active) await refresh();
      const selected = names === undefined ? undefined : [...entries.values()].filter(entry => names.includes(entry.suite.name)).map(entry => entry.item);
      if (names && (names.length === 0 || names.some(name => ![...entries.values()].some(entry => entry.suite.name === name))))
        throw new Error('No matching configured test suite');
      const source = new vscode.CancellationTokenSource();
      try { await run(new vscode.TestRunRequest(selected), source.token); return manager.status(); }
      finally { source.dispose(); }
    },
    async runBenchmarks(names, onOutput = () => {}) {
      if (!trusted() || closed) return manager.status();
      if (active || busy()) throw new Error('A wdos execution request is already active');
      if (!Array.isArray(names) || !names.length || names.length > 128 || names.some(name => typeof name !== 'string'))
        throw new Error('Select 1..128 exact configured benchmark names');
      await refresh();
      if (active || busy() || closed) throw new Error('A wdos execution request started during discovery');
      const selected = [...benchmarkEntries.values()].filter(entry => names.includes(entry.suite.name));
      if (names.some(name => !selected.some(entry => entry.suite.name === name))) throw new Error('No matching configured benchmark');
      current = new AbortController(); active++;
      const cancellation = current;
      idle = new Promise(resolve => { resolveIdle = resolve; });
      try {
        for (const { project, suite, folder } of selected) {
          if (closed || cancellation.signal.aborted) break;
          const key = crypto.createHash('sha256').update(project.workspace).digest('hex').slice(0, 16);
          const storage = path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'test-runs', key);
          const record = await queue.run({ project, suite, nodePath: nodePath(folder.uri), storage,
            signal: cancellation.signal, onOutput });
          benchmarkLatest.delete(folder.uri.toString() + ':' + suite.name);
          benchmarkLatest.set(folder.uri.toString() + ':' + suite.name, record);
          if (benchmarkLatest.size > 128) benchmarkLatest.delete(benchmarkLatest.keys().next().value);
        }
      } finally { active--; current = null; resolveIdle(); }
      return manager.status();
    },
    status: () => ({ active, suites: [...entries.values()].map(({ suite }) => suite), records: [...latest.values()],
      benchmarks: [...benchmarkEntries.values()].map(({ suite }) => suite), benchmarkRecords: [...benchmarkLatest.values()] }),
    async dispose() { closed = true; current?.abort(); await queue.dispose(); await idle; controller.dispose(); },
  };
  context.subscriptions.push({ dispose: () => { void manager.dispose(); } });
  void refresh();
  return manager;
}
module.exports = { registerTestExplorer };
