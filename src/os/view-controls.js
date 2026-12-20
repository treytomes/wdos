/** Page-only view controls. Never type a command, reboot or change VM input ownership. */

/** @typedef {{available:()=>boolean,state:()=>Promise<boolean>,set:(value:boolean)=>Promise<void>,
 * onChange?:(listener:()=>void)=>Promise<()=>void>}} NativeFullscreen */

/**
 * @param {{page:import('../display/page.js').Page,document:Document,
 * nativeFullscreen?:NativeFullscreen,notify?:(message:string)=>void}} options
 */
export function bindViewControls({page,document:doc,nativeFullscreen,notify=()=>{}}) {
  const slider=/** @type {HTMLInputElement|null} */(doc.getElementById('zoom'));
  const output=doc.getElementById('zoom-value');
  const button=/** @type {HTMLButtonElement|null} */(doc.getElementById('fullscreen'));
  const root=doc.documentElement;
  const native=nativeFullscreen?.available() ? nativeFullscreen : null;
  const supported=!!native || (doc.fullscreenEnabled!==false && typeof root.requestFullscreen==='function' && typeof doc.exitFullscreen==='function');
  let disposed=false,busy=false,revision=0;
  /** @type {(()=>void)|null} */
  let unlisten=null;
  const showZoom=()=>{
    if(slider){slider.value=String(page.zoom);slider.setAttribute('aria-valuetext',`${page.zoom}x`);}
    if(output)output.textContent=`${page.zoom}x`;
  };
  const zoom=()=>{
    try{page.setZoom(Number(slider?.value));}
    catch(error){notify(error instanceof Error?error.message:'Zoom refused');}
    showZoom();
  };
  /** @param {boolean} active actual, never optimistic, fullscreen state */
  const showFullscreen=active=>{
    if(!button||disposed)return;
    button.setAttribute('aria-pressed',String(active));
    button.textContent=active?'exit fullscreen':'fullscreen';
    button.title=supported?(active?'exit fullscreen':'enter fullscreen'):'fullscreen unavailable in this host';
  };
  const refresh=async()=>{
    const token=++revision;
    try{
      const active=native?await native.state():doc.fullscreenElement===root;
      if(token===revision)showFullscreen(active);
    }catch(error){
      if(!disposed&&token===revision)notify(error instanceof Error?error.message:'Fullscreen state unavailable');
    }
  };
  const toggle=async()=>{
    if(!button||disposed||busy||!supported)return;
    busy=true;button.disabled=true;++revision;
    try{
      if(native)await native.set(!await native.state());
      // Request directly in the click's call stack: never lose browser activation.
      else if(doc.fullscreenElement===root)await doc.exitFullscreen();
      else await root.requestFullscreen();
      await refresh();
    }catch(error){
      if(!disposed){await refresh();notify(`Fullscreen refused: ${error instanceof Error?error.message:String(error)}`);}
    }finally{
      busy=false;if(!disposed)button.disabled=!supported;
    }
  };
  const changed=()=>{void refresh();};
  slider?.addEventListener('input',zoom);
  button?.addEventListener('click',toggle);
  doc.addEventListener('fullscreenchange',changed);
  if(native?.onChange)void native.onChange(changed).then(stop=>{if(disposed)stop();else unlisten=stop;}).catch(error=>{if(!disposed)notify(String(error));});
  if(button)button.disabled=!supported;
  showZoom();void refresh();
  return {dispose(){
    disposed=true;++revision;unlisten?.();
    slider?.removeEventListener('input',zoom);button?.removeEventListener('click',toggle);
    doc.removeEventListener('fullscreenchange',changed);
  }};
}
