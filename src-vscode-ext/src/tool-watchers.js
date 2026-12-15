'use strict';
/** @typedef {{dispose:()=>void, onDidChange:(listener:()=>void)=>unknown,
 * onDidCreate:(listener:()=>void)=>unknown, onDidDelete:(listener:()=>void)=>unknown}} Watcher */

// One owner per activation. Old server callbacks may release their own watcher,
// but must never dispose a newer server's watcher or retain an obsolete root.
class ToolWatchers {
  /** @param {{createLanguage:()=>Watcher, createRuntime:(root:string)=>Watcher,
   * refresh:()=>Promise<unknown>, onError:(error:Error)=>void, delay?:number}} options */
  constructor({ createLanguage, createRuntime, refresh, onError, delay = 250 }) {
    this.createLanguage = createLanguage; this.createRuntime = createRuntime;
    this.refresh = refresh; this.onError = onError; this.delay = delay;
    this.closed = false;
    /** @type {Watcher|null} */ this.language = null;
    /** @type {Watcher|null} */ this.runtime = null;
    /** @type {string|null} */ this.root = null;
    /** @type {ReturnType<typeof setTimeout>|null} */ this.timer = null;
  }
  startLanguage() {
    if (this.closed) throw new Error('tool watchers are closed');
    this.clearLanguage();
    return this.language = this.createLanguage();
  }
  /** @param {Watcher|null} [watcher] */
  clearLanguage(watcher = this.language) {
    watcher?.dispose();
    if (this.language === watcher) this.language = null;
  }
  /** @param {string|null} root */
  watchRuntime(root) {
    if (this.closed) return;
    if (root === this.root) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.runtime?.dispose(); this.runtime = null;
    this.root = root;
    if (!root) return;
    this.runtime = this.createRuntime(root);
    const changed = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        Promise.resolve().then(() => this.closed ? undefined : this.refresh()).catch(this.onError);
      }, this.delay);
    };
    this.runtime.onDidChange(changed); this.runtime.onDidCreate(changed); this.runtime.onDidDelete(changed);
  }
  dispose() {
    this.closed = true;
    this.clearLanguage();
    this.runtime?.dispose(); this.runtime = null; this.root = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
module.exports = { ToolWatchers };
