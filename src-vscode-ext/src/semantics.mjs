// All positive binding decisions come from compiler IDs. Text is used only to
// locate candidates, verify edit spans, and conservatively reject unknown code.
import { createRequire } from 'node:module';
import { offsetAt } from './language.mjs';
const require = createRequire(import.meta.url);
const { tokens, selectableSymbol } = require('./forms.js');
const nodes = (source) => source.flatMap((node) => [node, ...nodes(node.children)]);
const key = (entry) => entry.uri + ':' + JSON.stringify(entry.range);
const contains = (language, entry, uri, offset, field = 'range') => entry.uri === uri
  && offsetAt(language.document(uri).text, entry[field].start) <= offset
  && offset <= offsetAt(language.document(uri).text, entry[field].end);
export function bindingAt(language, result, uri, position) {
  const offset = offsetAt(language.document(uri).text, position);
  const reference = result.references.find((entry) => contains(language, entry, uri, offset));
  const definition = reference ? result.definitions.filter((entry) => entry.id === reference.binding).at(-1)
    : result.definitions.find((entry) => !entry.generated && contains(language, entry, uri, offset));
  return { id: reference?.binding ?? definition?.id, name: reference?.name ?? definition?.name, definition };
}
async function contexts(language, uri, target, signal) {
  const first = await language.analysis(uri, { signal });
  if (!target.id?.startsWith('global:') || language.notebookContexts.has(uri)) return [first];
  await language.scan(signal);
  await language.materialize(signal);
  if (language.project && !language.scanComplete) throw new Error('Workspace source coverage is incomplete; global references/rename cannot omit files.');
  const results = [first];
  for (const [candidate, doc] of language.documents) {
    if (candidate === uri || language.notebookContexts.has(candidate)
      || !nodes(doc.parsed.nodes).some((node) => node.kind === 'symbol' && node.name === target.name)) continue;
    results.push(await language.analysis(candidate, { signal }));
  }
  return results;
}
export async function references(language, uri, position, { includeDeclaration = false, signal } = {}) {
  const result = await language.analysis(uri, { signal }), target = bindingAt(language, result, uri, position);
  if (!target.id) return [];
  const found = new Map();
  for (const context of await contexts(language, uri, target, signal)) {
    for (const entry of context.references) if (entry.binding === target.id) found.set(key(entry), { uri: entry.uri, range: entry.range });
    if (includeDeclaration) for (const entry of context.definitions) if (entry.id === target.id) found.set(key(entry), { uri: entry.uri, range: entry.range });
  }
  return [...found.values()];
}
function opaque(language, uri, definition) {
  const doc = language.document(uri);
  const relevant = nodes(doc.parsed.nodes).filter((node) => definition.id.startsWith('global:') || contains(language, { ...definition, range: definition.scope }, uri, node.start));
  return relevant.some((node) => ['eval', 'string->symbol', 'define-macro', 'define-syntax'].includes(node.head)
    || ['load', 'require'].includes(node.head) && !node.import);
}
const revisions = (language) => new Map([...language.documents, ...language.libraries].map(([uri, doc]) => [uri, doc.revision]));
function unchanged(language, snapshot, allowNew = false) {
  if (!allowNew && language.documents.size + language.libraries.size !== snapshot.size)
    throw new Error('The source index changed during rename; retry.');
  for (const [uri, revision] of snapshot) {
    if ((language.documents.get(uri) ?? language.libraries.get(uri))?.revision !== revision)
      throw new Error('Source changed during rename; retry against the current snapshot.');
  }
}
async function renamePlan(language, uri, position, signal) {
  const result = await language.analysis(uri, { signal }), target = bindingAt(language, result, uri, position);
  const initial = revisions(language);
  const definition = target.definition;
  if (language.notebookContexts.has(uri)) throw new Error('Notebook rename is deferred; cell source order is not live execution history.');
  if (!definition || definition.generated || definition.kind === 'macro' || definition.kind === 'type')
    throw new Error('Rename needs an ordinary, non-generated source binding.');
  if (!language.allowed(definition.uri) || language.libraries.has(definition.uri)) throw new Error('Runtime/library sources are read-only for rename.');
  const source = language.document(definition.uri).text;
  if (source.slice(offsetAt(source, definition.range.start), offsetAt(source, definition.range.end)) !== target.name)
    throw new Error('Escaped/generated spellings are not safe to rename automatically.');
  const results = await contexts(language, uri, target, signal);
  unchanged(language, initial, true);
  if (target.id.startsWith('global:') && !language.scanComplete) throw new Error('The workspace index is incomplete; global rename is unsafe.');
  const known = new Set(result.definitions.filter((entry) => entry.id === target.id).map(key));
  const edits = new Map();
  for (const context of results) {
    if (context.diagnostics.length) throw new Error('Resolve compiler diagnostics before renaming.');
    const declarations = context.definitions.filter((entry) => entry.id === target.id);
    const uses = context.references.filter((entry) => entry.binding === target.id);
    if (!declarations.length && uses.length) throw new Error('A global reference has no verified source origin in this entry context.');
    if (declarations.some((entry) => !known.has(key(entry)))) throw new Error('Another entry defines the same global name; rename is ambiguous.');
    for (const entry of [...declarations, ...uses]) {
      if (entry.generated || !language.allowed(entry.uri) || language.libraries.has(entry.uri)) throw new Error('Rename would edit generated or read-only source.');
      const text = language.document(entry.uri).text;
      if (text.slice(offsetAt(text, entry.range.start), offsetAt(text, entry.range.end)) !== target.name)
        throw new Error('A binding occurrence has no literal source token.');
      edits.set(key(entry), { uri: entry.uri, range: entry.range });
    }
    const involved = new Set([...declarations, ...uses].map((entry) => entry.uri));
    if (target.id.startsWith('global:')) for (const [candidate] of language.documents) involved.add(candidate);
    for (const candidate of involved) if (opaque(language, candidate, definition))
      throw new Error('Reflection or macro definitions make this rename unsafe.');
    if (context.expansions.some((entry) => entry.definition && (target.id.startsWith('global:') || contains(language, { ...definition, range: definition.scope }, entry.uri,
      offsetAt(language.document(entry.uri).text, entry.range.start)))))
      throw new Error('Opaque macro expansion may contain untracked binding occurrences.');
  }
  return { target, definition, results, edits: [...edits.values()], revisions: revisions(language) };
}
export async function prepareRename(language, uri, position, options = {}) {
  try {
    const plan = await renamePlan(language, uri, position, options.signal);
    const occurrence = plan.edits.find((entry) => contains(language, entry, uri, offsetAt(language.document(uri).text, position)));
    return occurrence ? { range: occurrence.range, placeholder: plan.target.name } : null;
  }
  catch (error) { if (error.name === 'AbortError') throw error; return null; }
}
export async function rename(language, uri, position, newName, options = {}) {
  if (typeof newName !== 'string' || newName.startsWith(':') || !selectableSymbol(newName))
    throw new Error('The new name must be a safe, bare Lisp identifier.');
  const plan = await renamePlan(language, uri, position, options.signal);
  await language.builtinDocs();
  unchanged(language, plan.revisions);
  if (options.signal?.aborted) throw Object.assign(new Error('Rename cancelled.'), { name: 'AbortError' });
  if (newName !== plan.target.name && ['special-form', 'macro'].includes(language.builtins[newName]?.kind))
    throw new Error('Rename would shadow a syntax binding; syntax capture is not yet safe to rename.');
  if (plan.target.id.startsWith('global:') && Object.hasOwn(language.builtins, newName))
    throw new Error('Global rename would shadow a built-in.');
  if (plan.target.id.startsWith('global:') && newName !== plan.target.name
    && [...language.documents.values()].some((doc) => nodes(doc.parsed.nodes).some((node) => node.kind === 'symbol' && node.name === newName)))
    throw new Error('The new global name already occurs in the indexed workspace and may capture or collide.');
  for (const context of plan.results) {
    for (const entry of [...context.definitions, ...context.references]) {
      const id = entry.id ?? entry.binding;
      if (entry.name !== newName || id === plan.target.id) continue;
      if (plan.target.id.startsWith('global:') || contains(language, { ...plan.definition, range: plan.definition.scope }, entry.uri,
        offsetAt(language.document(entry.uri).text, entry.range.start)))
        throw new Error('The new name would capture or collide with another binding.');
    }
  }
  // Syntax literals (else, =>, unquote, etc.) need not appear as ordinary
  // compiler references. Text can conservatively refuse, never approve, edits.
  if (newName !== plan.target.name && [...language.documents].some(([uri, doc]) =>
    nodes(doc.parsed.nodes).some((node) => node.kind === 'symbol' && node.name === newName
      && contains(language, { ...plan.definition, range: plan.definition.scope }, uri, node.start))))
    throw new Error('The new name already occurs in this scope and may capture syntax or another binding.');
  const changes = Object.create(null);
  for (const entry of plan.edits) (changes[entry.uri] ??= []).push({ range: entry.range, newText: newName });
  return { changes };
}
export async function signatureHelp(language, uri, position, options = {}) {
  const result = await language.analysis(uri, options);
  await language.builtinDocs();
  const doc = language.document(uri), offset = offsetAt(doc.text, position);
  const parsed = nodes(doc.parsed.nodes).filter((node) => node.kind === 'list' && node.start < offset && offset <= node.end)
    .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
  let head, args, start;
  if (parsed?.children[0]?.kind === 'symbol') {
    head = parsed.children[0].name; args = parsed.children.slice(1); start = parsed.children[0].start;
  } else if (doc.parsed.error) {
    const stack = [];
    for (const token of tokens(doc.text.slice(0, offset))) {
      if (token.kind === 'open') stack.push({ token, parts: [] });
      else if (token.kind === 'close') { const done = stack.pop(); if (stack.length && done) stack.at(-1).parts.push({ ...done.token, end: token.end }); }
      else if (stack.length) stack.at(-1).parts.push(token);
    }
    if (!stack.length || stack.some((frame) => frame.parts[0]?.kind !== 'atom')) return null;
    // An incomplete lexical/macro ancestor has no compiler binding metadata.
    if (stack.slice(0, -1).some((frame) => language.builtins[frame.parts[0].text]?.kind !== 'procedure')) return null;
    const frame = stack.at(-1);
    head = frame.parts[0].text; start = frame.parts[0].start; args = frame.parts.slice(1);
  } else return null;
  const reference = result.references.find((entry) => contains(language, entry, uri, start));
  if (!reference && !doc.parsed.error) return null;
  let definition = reference && result.definitions.filter((entry) => entry.id === reference.binding).at(-1);
  if (!reference && doc.parsed.error) definition = result.definitions.filter((entry) => entry.id === 'global:' + head).at(-1);
  if (reference?.binding && !reference.binding.startsWith('global:') && !definition?.signature) return null;
  const builtin = !definition && Object.hasOwn(language.builtins, head) ? language.builtins[head] : null;
  const label = definition?.signature || builtin?.call;
  if (!label || definition?.kind === 'macro') return null;
  const parameters = tokens(label).filter((token) => token.kind === 'atom').slice(1).map((token) => ({ label: [token.start, token.end] }));
  return { signatures: [{ label, parameters, documentation: { kind: 'markdown', value: definition?.documentation || builtin?.description || '' } }],
    activeSignature: 0, activeParameter: Math.min(Math.max(0, parameters.length - 1), args.filter((arg) => arg.end < offset).length) };
}
