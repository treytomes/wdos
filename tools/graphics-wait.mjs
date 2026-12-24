/* Test harness only. Cold source loading must be explicitly requested. */
/** @typedef {'transition' | 'cold-start'} GraphicsPhase */
/** Wait until ready, or until the step itself observes a prompt after yielding.
 * @param {() => boolean} ready
 * @param {() => Promise<void | boolean>} step
 * @param {GraphicsPhase} [phase]
 * @param {() => number} [now]
 */
export async function waitForGraphics(ready, step, phase = 'transition', now = () => performance.now()) {
  const limit = phase === 'cold-start' ? 60000 : 15000;
  for (const start = now(); now() - start < limit;) {
    if (ready()) return;
    if (await step()) return;
  }
  throw new Error(`${phase} state did not arrive within ${limit}ms`);
}
