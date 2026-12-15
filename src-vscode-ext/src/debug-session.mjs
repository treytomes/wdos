// A DAP adapter for the real wdos condition/restart debugger. No fake source
// breakpoints, call stack, stepping or implicit evaluation of user values.
import { resolve, dirname, basename } from 'node:path';
import { Runtime, defaultRoot, inside } from './runtime.mjs';

export class DebugSession {
  constructor(send, { RuntimeClass = Runtime } = {}) {
    this.send = send; this.RuntimeClass = RuntimeClass; this.sequence = 0;
    this.generation = 0; this.state = 'new'; this.finished = false; this.started = false;
    this.runtime = null; this.program = null; this.workspace = null; this.snapshot = null;
  }
  message(message) { this.send({ seq: ++this.sequence, ...message }); }
  event(event, body = {}) { this.message({ type: 'event', event, body }); }
  async request(request) {
    try {
      const body = await this.handle(request.command, request.arguments ?? {});
      this.message({ type: 'response', request_seq: request.seq, command: request.command, success: true, body: body ?? {} });
      if (request.command === 'initialize') this.event('initialized');
    } catch (error) {
      this.message({ type: 'response', request_seq: request.seq, command: request.command, success: false, message: error.message });
    }
  }
  onRuntime(event) {
    if (this.finished) return;
    if (event.type === 'output') this.event('output', { category: 'stdout', output: event.text });
    if (event.type === 'fault') {
      this.event('output', { category: 'stderr', output: event.text + '\n' });
      this.finish(1);
    }
    if (event.type === 'debugger') this.snapshot = event.snapshot;
    if (event.type === 'halted') this.finish(event.exit ?? 1);
    if (event.type !== 'ready' || !this.started) return;
    if (event.kind === 'debugger-input') {
      const wasPaused = this.state === 'paused', level = this.level;
      this.state = 'paused'; this.level = this.snapshot?.level; this.generation++;
      if (!wasPaused || level !== this.level) this.event('stopped', {
        reason: this.snapshot?.condition?.message === 'interrupted' ? 'pause' : 'exception',
        description: this.snapshot?.condition?.message || 'wdos break loop',
        threadId: 1, allThreadsStopped: true,
      });
      else this.event('invalidated', { areas: ['variables', 'stackFrames'] });
    } else if (event.kind === 'application-input') {
      this.state = 'input';
      this.event('output', { category: 'console', output: 'Program input requested. Use “wdos: Send Debug Input”.\n' });
    } else if (event.kind === 'prompt') this.finish(0);
  }
  requirePaused() {
    if (this.state !== 'paused' || !this.runtime?.accept) throw new Error('wdos is not paused at a debugger input boundary.');
  }
  frames() {
    this.requirePaused();
    const paths = this.snapshot?.frames ?? [];
    return (paths.length ? paths : [null]).map((path, index) => {
      let file = null;
      if (typeof path === 'string' && path.startsWith('/home/')) {
        const candidate = resolve(this.workspace, path.slice(6));
        if (inside(this.workspace, candidate)) file = candidate;
      } else if (typeof path === 'string' && path.startsWith('/lib/')) file = resolve(this.runtime.root, path.slice(1));
      return { id: this.generation * 1000 + index + 1,
        name: 'wdos break ' + (this.snapshot?.level ?? '?') + (path ? ': ' + basename(path) : ''),
        source: file ? { name: basename(file), path: file } : undefined,
        line: 0, column: 0,
        presentationHint: 'subtle' };
    });
  }
  frame(id) {
    const found = this.frames().find((frame) => frame.id === id);
    if (!found) throw new Error('The debugger frame is stale or unknown.');
    return found;
  }
  run() {
    this.started = true; this.state = 'running';
    this.runtime.runFile(this.program, 0).then((result) => {
      if (result.halted || !result.suspended) this.finish(result.exit ?? 0);
    }).catch((error) => { if (!this.finished) { this.event('output', { category: 'stderr', output: error.message + '\n' }); this.finish(1); } });
  }
  restart(name) {
    this.requirePaused();
    const index = this.snapshot?.restarts?.indexOf(name) ?? -1;
    if (index < 0) throw new Error('No active restart named ' + name + '. Choose a restart actually offered by wdos.');
    // Reserve before changing presentation state; choose the protected ordinal,
    // never splice a possibly escaped/truncated restart name into Lisp input.
    const reservation = this.runtime.reserve();
    const operation = this.runtime.submit(String(index), 0, reservation);
    this.state = 'running'; this.generation++;
    const generation = this.generation;
    this.event('continued', { threadId: 1, allThreadsContinued: true });
    operation.then((result) => {
      if (result.halted || !result.suspended) this.finish(result.exit ?? 0);
    }).catch((error) => {
      if (this.finished) return;
      this.event('output', { category: 'stderr', output: error.message + '\n' });
      if (generation === this.generation && this.runtime.accept && this.runtime.state === 'debugger-input') {
        this.state = 'paused';
        this.event('stopped', { reason: 'exception', description: error.message, threadId: 1, allThreadsStopped: true });
      } else this.finish(1);
    });
  }
  async handle(command, args) {
    switch (command) {
      case 'initialize': return {
        supportsConfigurationDoneRequest: true, supportsTerminateRequest: true,
        supportsEvaluateForHovers: false, supportsSetVariable: false,
        supportsStepBack: false, supportsRestartRequest: false,
        supportsExceptionInfoRequest: true,
      };
      case 'launch': {
        if (this.runtime) throw new Error('This debug session has already launched.');
        if (args.stopOnEntry) throw new Error('stopOnEntry/source stepping is not implemented by the wdos runtime.');
        if (typeof args.program !== 'string' || !args.program) throw new Error('A local Lisp program is required.');
        this.program = resolve(args.program);
        this.workspace = resolve(args.workspace || dirname(this.program));
        if (!inside(this.workspace, this.program)) throw new Error('The program is outside the selected workspace.');
        this.runtime = new this.RuntimeClass({ root: args.runtimeRoot || defaultRoot, workspace: this.workspace,
          writable: true, interactive: true, onEvent: (event) => this.onRuntime(event) });
        await this.runtime.boot();
        this.state = 'configured';
        return {};
      }
      case 'configurationDone': {
        if (this.state !== 'configured') throw new Error('Launch must complete before configurationDone.');
        this.run(); return {};
      }
      case 'threads': return { threads: [{ id: 1, name: 'wdos compiled Lisp' }] };
      case 'pause':
        if (this.state === 'paused') return {};
        if (!this.runtime?.interrupt()) throw new Error('No running wdos computation can be interrupted.');
        return {};
      case 'stackTrace': {
        const all = this.frames(), start = args.startFrame ?? 0, count = args.levels || all.length;
        return { stackFrames: all.slice(start, start + count), totalFrames: all.length };
      }
      case 'scopes':
        this.frame(args.frameId);
        if (!this.snapshot) throw new Error('The runtime has no protected debugger snapshot.');
        return { scopes: [{ name: 'Globals (bounded shallow snapshot)', presentationHint: 'globals',
          expensive: false, variablesReference: this.generation * 1000 + 500, namedVariables: this.snapshot.variables.length }] };
      case 'variables':
        this.requirePaused();
        if (args.variablesReference !== this.generation * 1000 + 500) throw new Error('The variable reference is stale or unknown.');
        return { variables: (this.snapshot?.variables ?? []).slice(args.start ?? 0,
          args.count ? (args.start ?? 0) + args.count : undefined).map((entry) => ({ name: entry.name, value: entry.value,
          type: entry.type, variablesReference: 0, presentationHint: { attributes: ['readOnly'] } })) };
      case 'evaluate': {
        this.requirePaused();
        if (args.frameId !== undefined) this.frame(args.frameId);
        if (typeof args.expression !== 'string') throw new Error('An expression is required.');
        if (args.context !== undefined && args.context !== 'repl') {
          const entry = this.snapshot?.variables?.find((value) => value.name === args.expression.trim());
          if (!entry) throw new Error('Automatic evaluation is snapshot-only; use the Debug Console to evaluate Lisp.');
          return { result: entry.value, type: entry.type, variablesReference: 0 };
        }
        const level = this.snapshot?.level;
        await this.runtime.evaluate(args.expression, 10000);
        if (this.snapshot?.level > level) throw new Error(this.snapshot.condition?.message || 'Evaluation entered a nested break loop.');
        return { result: this.snapshot?.result?.value ?? '#<unspecified>', type: this.snapshot?.result?.type, variablesReference: 0 };
      }
      case 'continue': this.restart('continue'); return { allThreadsContinued: true };
      case 'wdos/invokeRestart': this.restart(args.name); return {};
      case 'wdos/input':
        if (this.state !== 'input' || typeof args.text !== 'string') throw new Error('The program is not waiting for an application input line.');
        this.runtime.line(args.text); this.state = 'running'; return {};
      case 'exceptionInfo':
        this.requirePaused();
        return { exceptionId: this.snapshot?.condition?.kind || 'wdos condition', description: this.snapshot?.condition?.message,
          breakMode: 'always', details: { message: this.snapshot?.condition?.message } };
      case 'setBreakpoints': return { breakpoints: (args.breakpoints ?? []).map(() => ({
        verified: false, message: 'The runtime exposes conditions/restarts, not source breakpoints.',
      })) };
      case 'next': case 'stepIn': case 'stepOut': throw new Error('Source stepping is not implemented by the wdos runtime.');
      case 'disconnect': case 'terminate': await this.close(); return {};
      default: throw new Error('Unsupported wdos debug request: ' + command);
    }
  }
  finish(code) {
    if (this.finished) return;
    this.finished = true; this.state = 'terminated';
    this.event('exited', { exitCode: code }); this.event('terminated');
    this.runtime?.close();
  }
  async close() { this.finish(0); await this.runtime?.close(); }
}
