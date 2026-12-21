/** An explicit VM exit closes only the desktop console, never a browser tab. */

/**
 * @param {{desktop:boolean,close:()=>Promise<void>,notify?:(message:string)=>void}} options
 * @returns {(status:number)=>void} kernel lifecycle callback, after Host cleanup
 */
export function createWindowExit({desktop,close,notify=()=>{}}) {
  let requested=false;
  return () => {
    if(!desktop||requested)return;
    requested=true;
    // Finish the kernel's synchronous exit handling before issuing native close.
    // Failure leaves the already-halted VM visible; never restart or force quit.
    void Promise.resolve().then(close).catch(error=>{
      notify(`Close window refused: ${error instanceof Error?error.message:String(error)}`);
    });
  };
}
