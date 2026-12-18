'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { diskBridge } = require('../../src/node/disk.mjs');
const REPORT_LIMIT = 4 * 1024 * 1024;

// Printed paths are data, never general filesystem authority. Only one direct,
// generated child of the explicitly configured root can supply listed files.
function reportDirectory(output, specification) {
  const marker = path.join(specification.root, specification.directoryPrefix);
  const candidates = new Set();
  let offset = 0;
  while ((offset = output.indexOf(marker, offset)) !== -1) {
    let end = offset + marker.length;
    while (end < output.length && /[A-Za-z0-9_-]/.test(output[end])) end++;
    const name = output.slice(offset, end);
    const next = output[end];
    const previous = offset ? output[offset - 1] : '';
    if ((!previous || /[\s;]/.test(previous)) && (!next || /[\s;]/.test(next)) &&
        name.length > marker.length && path.dirname(name) === specification.root)
      candidates.add(name);
    offset = end;
  }
  if (candidates.size !== 1) throw new Error('Runner must report exactly one configured generated evidence directory');
  return [...candidates][0];
}
async function captureBenchmark(record, suite, streams) {
  if (suite.kind !== 'benchmark') return;
  record.kind = 'benchmark'; record.workload = suite.workload; record.methodology = suite.methodology;
  const sources = { ...streams }, errors = [];
  if (suite.report) {
    record.report = { files: [], errors: [] };
    try {
      record.report.source = reportDirectory(streams.stdout + '\n' + streams.stderr, suite.report);
      const bridge = diskBridge(record.report.source);
      let total = 0;
      for (const file of suite.report.files) {
        try {
          const bytes = await bridge.read(file);
          total += bytes.length;
          if (total > REPORT_LIMIT) throw new Error('Benchmark report exceeds 4 MiB');
          const local = 'report-' + record.report.files.length + '.txt';
          await fs.writeFile(path.join(record.directory, local), bytes, { flag: 'wx' });
          record.report.files.push({ file, local, size: bytes.length,
            sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
          sources['report:' + file] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (error) { record.report.errors.push(file + ': ' + error.message); }
      }
    } catch (error) { record.report.errors.push(error.message); }
    errors.push(...record.report.errors);
  }
  const linesBySource = new Map();
  record.measurements = suite.measurements.map(metric => {
    const values = [], invalid = [];
    if (!linesBySource.has(metric.source)) linesBySource.set(metric.source, (sources[metric.source] ?? '').split(/\r?\n/, 4097));
    const lines = linesBySource.get(metric.source);
    if (lines.length > 4096) invalid.push('Measurement source exceeds 4096 lines');
    for (const line of lines.slice(0, 4096)) {
      const prefixes = Array.isArray(metric.prefix) ? metric.prefix : [metric.prefix];
      const prefix = prefixes.filter(prefix => line.startsWith(prefix)).sort((a, b) => b.length - a.length)[0];
      if (prefix === undefined) continue;
      if (line.length > 65536) { invalid.push('Measurement line exceeds 65536 characters'); break; }
      const tail = line.slice(prefix.length).trim();
      if (metric.kind === 'text') {
        if (tail.length > 2048) invalid.push('Text measurement exceeds 2048 characters');
        else if (tail) values.push(tail);
      }
      else if (metric.kind === 'number') {
        if (/^\d+(?:\.\d+)?$/.test(tail) && Number.isFinite(Number(tail))) values.push(Number(tail));
        else invalid.push('Invalid numeric evidence');
      } else {
        // An empty prefix selects JSON lines only, not arbitrary textual output.
        if (!tail.startsWith('{')) continue;
        try {
          const data = JSON.parse(tail);
          if (!Object.hasOwn(data, metric.field)) continue;
          const value = data[metric.field];
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid JSON measurement');
          values.push(value);
        } catch (error) { invalid.push(error.message); }
      }
      if (values.length > 128 || invalid.length > 128) { invalid.push('Measurement evidence exceeds 128 samples'); break; }
    }
    if (!values.length || invalid.length) errors.push(metric.name + ': ' + (invalid[0] ?? 'No measurement evidence'));
    return { ...metric, values: values.slice(0, 128), available: values.length > 0 && !invalid.length,
      error: invalid[0] ?? (!values.length ? 'No measurement evidence' : undefined) };
  });
  record.measurementErrors = errors;
  // Failed/cancelled computations retain any partial evidence, never a derived
  // improvement. A successful exit without requested evidence is not a benchmark.
  if (errors.length && record.outcome === 'passed') {
    record.outcome = 'failed'; record.message = 'Benchmark evidence incomplete: ' + errors[0];
  }
}
function benchmarkSummary(record) {
  const rows = [
    '# ' + record.suite, '', 'Outcome: ' + record.outcome + ' — ' + record.message,
    'Workload: ' + record.workload, 'Evaluator: ' + record.vm,
    'Runtime fingerprint: ' + (record.runtime ?? 'unavailable'),
    'Adapter wall time: ' + Math.round(record.wallMs) + ' ms (not VM-only)',
    '', 'Methodology: ' + record.methodology, '',
  ];
  for (const metric of record.measurements ?? [])
    rows.push(metric.name + ': ' + (metric.available ? metric.values.join(', ') : 'unavailable (' + metric.error + ')') +
      ' ' + metric.unit, 'Scope: ' + metric.scope, '');
  rows.push('Artifact: ' + record.directory, 'Reported source: ' + (record.report?.source ?? 'none'),
    '', 'Source hashes cover explicitly listed inputs only. No automatic retry, comparison or performance claim.');
  for (const file of record.report?.files ?? []) rows.push('Evidence file: ' + file.file + ' -> ' + file.local + ' SHA-256 ' + file.sha256);
  for (const [file, hash] of Object.entries(record.sources ?? {})) rows.push('Input SHA-256: ' + file + ' ' + hash);
  return rows.join('\n');
}
module.exports = { captureBenchmark, reportDirectory, benchmarkSummary };
