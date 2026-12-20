/** Integer VM zoom/fullscreen: deterministic layout/input and injected host controls. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDisplaySystem, createPage, displayMode, rgb } from '../src/display/index.js';
import { bindViewControls } from '../src/os/view-controls.js';
import { ConsoleInput } from '../src/input/console.js';
import { check, group, report, ATLAS, makeCanvas, makeWindow, makeDocument, makeKeyboard } from './paces-fixtures.mjs';

group('VM view controls');
await check('toolbar replaces demos with accessible1..16 integer zoom immediately before fullscreen',()=>{
  const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/id="demos"|display demos/u);
  assert.match(html,/<input id="zoom"[^>]*min="1"[^>]*max="16"[^>]*step="1"[^>]*value="1"/u);
  assert.match(html,/<label id="zoom-control"[\s\S]*?<\/label>\s*<button id="fullscreen"/u);
  assert.match(html,/id="fullscreen"[^>]*aria-pressed="false"/u);
});
await check('integer zoom divides the chrome-free viewport, uses nearest pixel blocks, and restores normal DPR',()=>{
  const canvas=makeCanvas(),win=makeWindow({width:803,height:639,dpr:2});
  const page=createPage({canvas,window:win,document:makeDocument(),insetBottom:39});
  let resizes=0;page.onResize(()=>{resizes++;});
  for(let zoom=2;zoom<=16;zoom++){
    page.setZoom(zoom);
    assert.equal(page.width,Math.floor(803/zoom));assert.equal(page.height,Math.floor(600/zoom));
    assert.equal(page.dpr,1);assert.equal(canvas.width,page.width);assert.equal(canvas.height,page.height);
    assert.equal(canvas.style.width,`${page.width*zoom}px`);assert.equal(canvas.style.height,`${page.height*zoom}px`);
    assert.equal(canvas.style.imageRendering,'pixelated');assert.equal(canvas.context.imageSmoothingEnabled,false);
    assert.equal(page.poll(),false);
  }
  assert.equal(resizes,15);page.setZoom(16);assert.equal(resizes,15);
  for(const bad of [0,17,1.5,NaN,Infinity])assert.throws(()=>page.setZoom(bad),RangeError);
  page.setZoom(1);assert.equal(page.width,803);assert.equal(page.dpr,2);assert.equal(canvas.width,1606);
  assert.equal(canvas.style.width,'100%');assert.equal(canvas.style.height,'calc(100% - 39px)');
  page.dispose();
});
await check('zoom relays out text/pixels/sprites/tiles/solid and hidden reserves, keeping top-left content',()=>{
  const screen=createDisplaySystem({canvas:makeCanvas(),window:makeWindow({width:800,height:600,dpr:2}),
    document:makeDocument(),atlas:ATLAS,stack:{0:displayMode.pixel,1:displayMode.sprite,2:displayMode.tile,3:displayMode.text,4:displayMode.text,7:displayMode.solidColor}});
  const hidden=screen.manager.setMode(5,displayMode.pixel);screen.manager.setMode(5,displayMode.off);
  const displays=[...Array.from({length:5},(_,i)=>screen.display(i)),screen.display(7),hidden];
  let layouts=0;
  for(const display of displays){
    const original=display.layout.bind(display);
    display.layout=page=>{layouts++;assert.equal(page.zoom,4);original(page);};
  }
  const pixel=/** @type {import('../src/display/pixel.js').PixelDisplay} */(screen.display(0));
  pixel.setPixel(2,3,rgb(255,0,0));
  screen.page.setZoom(4);assert.equal(layouts,7);assert.equal(screen.page.width,200);
  assert.equal(pixel.width,200);assert.equal(pixel.height,150);assert.equal(pixel.pixel(2,3)?.r,255);
  assert.equal(screen.text?.cols,25);assert.equal(screen.text?.rows,12);
  assert.equal(screen.text?.consoleInput.presentationScale,4);screen.render();
  assert.equal(screen.page.context.imageSmoothingEnabled,false);screen.dispose();
});
await check('scaled pointer/capture coordinates and pixel wheel deltas convert once, text cells remain logical',()=>{
  const keyboard=makeKeyboard(),owner=new ConsoleInput(keyboard.window),captures=new Set();
  const surface=Object.assign(new EventTarget(),{
    getBoundingClientRect:()=>({left:10.5,top:20.25}),closest:()=>null,
    setPointerCapture(/** @type {number} */id){captures.add(id);},
    releasePointerCapture(/** @type {number} */id){captures.delete(id);},
    hasPointerCapture(/** @type {number} */id){return captures.has(id);},
  });
  owner.pointer.bind(/** @type {HTMLCanvasElement} */(/** @type {unknown} */(surface)));
  owner.cell={width:8,height:12};owner.resize(25,12,200,150);owner.presentationScale=4;owner.setSubscription(2,31);
  const fire=(/** @type {string} */type,/** @type {Record<string,unknown>} */fields={})=>{
    const event=new Event(type,{cancelable:true});
    for(const [key,value]of Object.entries({pointerType:'mouse',pointerId:1,clientX:10.5+4*17,clientY:20.25+4*25,
      buttons:0,button:-1,deltaX:8,deltaY:12,deltaMode:0,...fields}))Object.defineProperty(event,key,{value});
    surface.dispatchEvent(event);
  };
  fire('pointerdown',{buttons:1,button:0});let event=owner.readGeneral(0,3072);assert.ok(event&&!(event instanceof Promise));
  assert.equal(event.x,17);assert.equal(event.y,25);assert.deepEqual(owner.positionToCell(event.x??0,event.y??0),[2,2]);
  fire('pointerup',{button:0,clientX:10.5-8});event=owner.readGeneral(0,3072);assert.ok(event&&!(event instanceof Promise));
  assert.equal(event.x,-2);assert.equal(captures.size,0);
  fire('wheel');event=owner.readGeneral(0,3072);assert.ok(event&&!(event instanceof Promise));
  assert.equal(event.dx,2);assert.equal(event.dy,3);
  fire('wheel',{deltaMode:1});event=owner.readGeneral(0,3072);assert.ok(event&&!(event instanceof Promise));
  assert.equal(event.dx,8);assert.equal(event.dy,12);owner.dispose();
});
await check('native candidate caret applies the inverse scale with canvas origin once, not DPR',()=>{
  const owner=new ConsoleInput();owner.width=200;owner.height=150;owner.presentationScale=4;
  owner.pointer.surface=/** @type {HTMLCanvasElement} */(/** @type {unknown} */(Object.assign(new EventTarget(),{getBoundingClientRect:()=>({left:10.5,top:20.25})})));
  const style=/** @type {CSSStyleDeclaration} */({});
  owner.text.proxy=/** @type {HTMLTextAreaElement} */(/** @type {unknown} */({style}));
  owner.text.caret={x:17,y:25,height:12};owner.text.place();
  assert.equal(style.left,'78.5px');assert.equal(style.top,'120.25px');assert.equal(style.height,'48px');
  owner.text.proxy=null;owner.dispose();
});
await check('trusted multiline REPL input survives zoom16 and return with its data/caret/history and pending reader',async()=>{
  const keyboard=makeKeyboard();
  Object.assign(keyboard.window,{innerWidth:800,innerHeight:600,devicePixelRatio:2});
  const screen=createDisplaySystem({canvas:makeCanvas(),window:keyboard.window,document:makeDocument(),atlas:ATLAS});
  const text=screen.text;assert.ok(text);let settled=false;
  const pending=text.input({prompt:'> ',clipboard:true,byteLimit:4096,window:keyboard.window}).then(value=>{settled=true;return value;});
  text.pastePromptText('(+ 1\n   2)');const input=text._input;
  keyboard.key('ArrowLeft');keyboard.release('ArrowLeft');const cursor=input?.cursor;
  screen.page.setZoom(16);await Promise.resolve();
  assert.equal(settled,false);assert.equal(text._input,input);assert.equal(text.typing,'(+ 1\n   2)');assert.equal(input?.cursor,cursor);
  assert.ok(text.column>=0&&text.column<text.cols);assert.ok(text.row>=0&&text.row<text.rows);
  screen.page.setZoom(1);keyboard.key('Enter');keyboard.release('Enter');
  assert.equal(await pending,'(+ 1\n   2)');screen.dispose();text.consoleInput.dispose();
});

function controlsFixture(){
  const slider=Object.assign(new EventTarget(),{value:'1',attributes:new Map(),setAttribute(/** @type {string} */k,/** @type {string} */v){this.attributes.set(k,v);}});
  const button=Object.assign(new EventTarget(),{disabled:false,textContent:'',title:'',attributes:new Map(),setAttribute(/** @type {string} */k,/** @type {string} */v){this.attributes.set(k,v);}});
  const output={textContent:''};
  const root={requestFullscreen:()=>{doc.fullscreenElement=root;doc.dispatchEvent(new Event('fullscreenchange'));return Promise.resolve();}};
  const doc=Object.assign(new EventTarget(),{fullscreenEnabled:true,fullscreenElement:/** @type {unknown} */(null),documentElement:root,
    exitFullscreen:()=>{doc.fullscreenElement=null;doc.dispatchEvent(new Event('fullscreenchange'));return Promise.resolve();},
    getElementById:(/** @type {string} */id)=>({zoom:slider,'zoom-value':output,fullscreen:button})[id]??null});
  const page=createPage({canvas:makeCanvas(),window:makeWindow(),document:makeDocument()});
  /** @type {string[]} */const errors=[];
  return {page,doc,slider,button,output,root,errors};
}
/** Flush chained control promises, without timers/polling. */
async function settle(){for(let i=0;i<10;i++)await Promise.resolve();}
await check('browser fullscreen uses direct activation, actual change/Escape state, serializes clicks and retries refusals',async()=>{
  const f=controlsFixture(),controls=bindViewControls({page:f.page,document:/** @type {Document} */(/** @type {unknown} */(f.doc)),notify:m=>f.errors.push(m)});
  f.slider.value='4';f.slider.dispatchEvent(new Event('input'));assert.equal(f.page.zoom,4);assert.equal(f.output.textContent,'4x');
  f.button.dispatchEvent(new Event('click'));assert.equal(f.doc.fullscreenElement,f.root);await settle();
  assert.equal(f.button.attributes.get('aria-pressed'),'true');assert.equal(f.button.textContent,'exit fullscreen');
  f.doc.fullscreenElement=null;f.doc.dispatchEvent(new Event('fullscreenchange'));await settle();
  assert.equal(f.button.attributes.get('aria-pressed'),'false');
  let attempts=0;f.root.requestFullscreen=()=>{attempts++;return Promise.reject(new Error('denied'));};
  f.button.dispatchEvent(new Event('click'));f.button.dispatchEvent(new Event('click'));await settle();
  assert.equal(attempts,1);assert.equal(f.button.disabled,false);assert.match(f.errors[0]??'',/denied/u);
  f.button.dispatchEvent(new Event('click'));await settle();assert.equal(attempts,2);
  controls.dispose();f.slider.value='8';f.slider.dispatchEvent(new Event('input'));assert.equal(f.page.zoom,4);f.page.dispose();
});
await check('native fullscreen toggles actual window state and cleans late subscription; browser-disabled hosts stay disabled',async()=>{
  const f=controlsFixture();let active=false,changes=()=>{};let unlistens=0;
  const native={available:()=>true,state:async()=>active,set:async(/** @type {boolean} */value)=>{active=value;changes();},
    onChange:async(/** @type {()=>void} */fn)=>{changes=fn;return()=>{unlistens++;};}};
  const controls=bindViewControls({page:f.page,document:/** @type {Document} */(/** @type {unknown} */(f.doc)),nativeFullscreen:native});
  await settle();f.button.dispatchEvent(new Event('click'));await settle();assert.equal(active,true);assert.equal(f.button.attributes.get('aria-pressed'),'true');
  f.button.dispatchEvent(new Event('click'));await settle();assert.equal(active,false);controls.dispose();assert.equal(unlistens,1);
  f.doc.fullscreenEnabled=false;
  const unavailable=bindViewControls({page:f.page,document:/** @type {Document} */(/** @type {unknown} */(f.doc))});
  assert.equal(f.button.disabled,true);unavailable.dispose();f.page.dispose();
});
await check('Tauri grants only the main window fullscreen setter and production page wires controls without demo commands',()=>{
  const caps=JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json',import.meta.url),'utf8'));
  assert.deepEqual(caps.windows,['main']);assert.ok(caps.permissions.includes('core:window:allow-set-fullscreen'));
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(app,/bindViewControls\(\{page:screen\.page,document,nativeFullscreen:native\.nativeFullscreen/u);
  const source=readFileSync(new URL('../src/os/view-controls.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/submitHostLine|dispatchEvent|devicePixelRatio|canvas\.width/u);
});
await report();
