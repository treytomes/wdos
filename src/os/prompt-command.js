/** Private page commands: lifecycle, never prompt spelling or keyboard injection. */
export function createPromptCommand(
  /** @type {{state:()=>string, status:()=>string, typing:()=>string|null,
   * submit:(line:string)=>void, supported:()=>boolean, wait?:()=>Promise<void>,
   * now?:()=>number, failureVersion?:()=>number}} */ options) {
  let pending = false;
  return async (/** @type {string} */ line) => {
    if (!options.supported()) throw new Error('session images require the compiled prompt');
    if (pending || options.status() !== 'running' || options.state() !== 'prompt' ||
        options.typing() === null) throw new Error('busy: return to an empty top-level prompt');
    if (options.typing() !== '') throw new Error('a line is half typed');
    pending = true;
    try {
      const failure = options.failureVersion?.();
      options.submit(line);
      const now = options.now ?? Date.now, started = now();
      while (options.typing() !== '') {
        if (options.status() !== 'running') throw new Error('the machine stopped');
        if (options.failureVersion?.() !== failure) return false;
        if (['debugger-input', 'application-input', 'continuation'].includes(options.state())) return false;
        if (now() - started > 120000) throw new Error('the line did not finish');
        await (options.wait?.() ?? new Promise(resolve => setTimeout(resolve, 20)));
      }
      return options.status() === 'running' && options.state() === 'prompt' &&
        options.failureVersion?.() === failure;
    } finally {
      pending = false;
    }
  };
}
