/** Page-only view controls. Never type a command, reboot or change VM input ownership. */

/** @typedef {{available:()=>boolean,state:()=>Promise<boolean>,set:(value:boolean)=>Promise<void>,
 * onChange?:(listener:()=>void)=>Promise<()=>void>}} NativeFullscreen */

const ZOOM_KEY='wdos.view.zoom';
const FULLSCREEN_KEY='wdos.view.fullscreen';

/** Storage may be denied even when its getter exists. */
function viewStorage() {
  if(typeof window==='undefined')return null;
  try{return globalThis.localStorage ?? null;}catch{return null;}
}

/**
 * @param {{page:import('../display/page.js').Page,document:Document,
 * nativeFullscreen?:NativeFullscreen,storage?:Pick<Storage,'getItem'|'setItem'>|null,
 * notify?:(message:string)=>void}} options
 */
export function bindViewControls({page,document:doc,nativeFullscreen,storage=viewStorage(),notify=()=>{}}) {
  const slider=/** @type {HTMLInputElement|null} */(doc.getElementById('zoom'));
  const output=doc.getElementById('zoom-value');
  const button=/** @type {HTMLButtonElement|null} */(doc.getElementById('fullscreen'));
  const root=doc.documentElement;
  const native=nativeFullscreen?.available() ? nativeFullscreen : null;
  const supported=!!native || (doc.fullscreenEnabled!==false && typeof root.requestFullscreen==='function' && typeof doc.exitFullscreen==='function');
  let disposed=false,busy=false,revision=0,restoring=false,storageWarned=false,closing=false;
  /** @type {boolean|null} */ let lastActual=null;
  /** @type {boolean|null} */ let savedFullscreen=null;
  /** @param {string} key bounded app-owned preference */
  const read=key=>{try{return storage?.getItem(key)??null;}catch{return null;}};
  /** @param {string} key app-owned preference @param {string} value validated scalar */
  const save=(key,value)=>{
    if(disposed||closing)return;
    try{storage?.setItem(key,value);}
    catch{if(!storageWarned){storageWarned=true;notify('View settings could not be saved in this host');}}
  };
  const savedZoom=read(ZOOM_KEY);
  if(savedZoom!==null && /^(?:[1-9]|1[0-6])$/u.test(savedZoom))page.setZoom(Number(savedZoom));
  const full=read(FULLSCREEN_KEY);
  if(full==='true'||full==='false')savedFullscreen=full==='true';
  /** @type {(()=>void)|null} */
  let unlisten=null;
  const showZoom=()=>{
    if(slider){slider.value=String(page.zoom);slider.setAttribute('aria-valuetext',`${page.zoom}x`);}
    if(output)output.textContent=`${page.zoom}x`;
  };
  const zoom=()=>{
    try{page.setZoom(Number(slider?.value));save(ZOOM_KEY,String(page.zoom));}
    catch(error){notify(error instanceof Error?error.message:'Zoom refused');}
    showZoom();
  };
  /** @param {boolean} active actual, never optimistic, fullscreen state */
  const showFullscreen=active=>{
    if(!button||disposed)return;
    button.setAttribute('aria-pressed',String(active));
    button.textContent=active?'exit fullscreen':'fullscreen';
    button.title=supported?(active?'exit fullscreen':
      !native&&savedFullscreen===true?'restore saved fullscreen (browser requires a click)':'enter fullscreen'):'fullscreen unavailable in this host';
  };
  /** @param {boolean} [persist] only accepted state transitions, not initial observations */
  const refresh=async(persist=false)=>{
    const token=++revision;
    try{
      const active=native?await native.state():doc.fullscreenElement===root;
      if(!disposed&&token===revision){
        if(persist && lastActual!==null && active!==lastActual){
          savedFullscreen=active;save(FULLSCREEN_KEY,String(active));
        }
        lastActual=active;showFullscreen(active);
      }
    }catch(error){
      if(!disposed&&token===revision)notify(error instanceof Error?error.message:'Fullscreen state unavailable');
    }
  };
  const toggle=async()=>{
    if(!button||disposed||busy||!supported)return;
    busy=true;button.disabled=true;++revision;
    try{
      if(native){
        const active=await native.state();
        if(disposed)return;
        await native.set(!active);
      }
      // Request directly in the click's call stack: never lose browser activation.
      else if(doc.fullscreenElement===root)await doc.exitFullscreen();
      else await root.requestFullscreen();
      await refresh(true);
    }catch(error){
      if(!disposed){await refresh();notify(`Fullscreen refused: ${error instanceof Error?error.message:String(error)}`);}
    }finally{
      busy=false;if(!disposed)button.disabled=!supported;
    }
  };
  const changed=()=>{if(!restoring&&!closing)void refresh(true);};
  // Do not mistake automatic fullscreen teardown on page close for an explicit
  // exit preference. No unload-time native calls or storage rewrites.
  const leaving=()=>{closing=true;};
  const returning=()=>{closing=false;void refresh();};
  slider?.addEventListener('input',zoom);
  button?.addEventListener('click',toggle);
  doc.addEventListener('fullscreenchange',changed);
  doc.defaultView?.addEventListener('pagehide',leaving);
  doc.defaultView?.addEventListener('pageshow',returning);
  if(native?.onChange)void native.onChange(changed).then(stop=>{if(disposed)stop();else unlisten=stop;}).catch(error=>{if(!disposed)notify(String(error));});
  if(button)button.disabled=!supported;
  showZoom();
  const ready=(async()=>{
    if(native&&savedFullscreen!==null){
      restoring=true;busy=true;if(button)button.disabled=true;
      try{
        const active=await native.state();
        if(!disposed&&active!==savedFullscreen)await native.set(savedFullscreen);
      }catch(error){if(!disposed)notify(`Fullscreen restore refused: ${error instanceof Error?error.message:String(error)}`);}
      finally{restoring=false;busy=false;if(button&&!disposed)button.disabled=!supported;}
    }
    await refresh();
    if(!disposed&&!native&&savedFullscreen===true&&doc.fullscreenElement!==root&&supported)
      notify('Fullscreen preference saved; click fullscreen to restore it (browser requires a user gesture)');
  })();
  return {ready,dispose(){
    disposed=true;++revision;unlisten?.();
    slider?.removeEventListener('input',zoom);button?.removeEventListener('click',toggle);
    doc.removeEventListener('fullscreenchange',changed);
    doc.defaultView?.removeEventListener('pagehide',leaving);
    doc.defaultView?.removeEventListener('pageshow',returning);
  }};
}
