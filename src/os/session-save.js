/** Private page action shared by the toolbar, Host+S and developer acceptance. */
export function createSessionSave(
  /** @type {{closeMenus:()=>void, supported:()=>boolean,
   * command:(line:string)=>Promise<boolean>, read:()=>Promise<Uint8Array>,
   * download:(bytes:Uint8Array)=>void, list:()=>Promise<void>,
   * failure:(what:string,error:unknown)=>Promise<void>}} */ options) {
  let saving = false;
  return async () => {
    options.closeMenus();
    if (saving) {
      await options.failure('save', new Error('busy: an image save is still running'));
      return;
    }
    saving = true;
    try {
      if (!options.supported()) throw new Error('session images require the compiled prompt');
      if (!(await options.command('(save "/home/session.wdimg")'))) return;
      options.download(await options.read());
      await options.list();
    } catch (error) {
      await options.failure('save', error);
    } finally {
      saving = false;
    }
  };
}
