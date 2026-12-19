/** A system-owned canvas plane. Policy and row painting run in isolated Lisp. */
import { createCog, readAll } from '../cog/index.js';
import { MString, sym, listItems } from '../cog/values.js';
import { toastMessage } from '../fs/toast.js';
import { TextDisplay } from './text.js';
import { color } from './color.js';
export class ToastDisplay {
  /** @param {{source:string,atlas:import('./font-atlas.js').FontAtlas,now:()=>number,wake:()=>void}} options */
  constructor({source,atlas,now,wake}){
    this.now=now;this.wake=wake;this.owner=0;this.disposed=false;this.dirty=true;this.next=Infinity;this.count=0;this.frameKey='';
    this.vm=createCog({bare:true,now:()=>performance.now(),write:()=>{throw new Error('toast service cannot print');}});
    for(const form of readAll(source))this.vm.evalTop(form);
    this.text=new TextDisplay({atlas,dataOnly:true,now});this.text.cursorVisible=false;
  }
  /** @param {string} name @param {import('../cog/values.js').Value[]} args */
  call(name,args){
    this.vm.calls=0;this.vm.deadline=this.vm.now()+50;
    try{return this.vm.apply(this.vm.globals.get(sym(name))?.value??false,args);}
    finally{this.vm.deadline=null;}
  }
  /** Fresh owner token per Host; no application can access the service VM. */
  backend(){
    const owner=++this.owner;
    return {post:(/** @type {string} */text,/** @type {number} */level,/** @type {number} */duration)=>{
      if(this.disposed)return false;
      const m=toastMessage(text,level,duration);
      const accepted=this.call('%toast-post',[new MString(m.text),BigInt(m.level),BigInt(m.duration),BigInt(owner),BigInt(Math.floor(this.now()))])===true;
      if(accepted){this.dirty=true;this.wake();}return accepted;
    },clear:()=>{if(!this.disposed){this.call('%toast-clear',[BigInt(owner)]);this.dirty=true;this.wake();}}};
  }
  /** @param {import('./page.js').PageLike} page */
  layout(page){this.text.layout(page);this.dirty=true;}
  tick(){
    const result=this.call('%toast-frame',[BigInt(this.text.cols),BigInt(this.text.rows),BigInt(Math.floor(this.now()))]);
    if(!Array.isArray(result)||result.length!==3)throw new Error('invalid toast service frame');
    const rows=listItems(result[0]);if(rows===null||rows.length>12)throw new Error('invalid toast service rows');
    const paint=rows.map(row=>{
      if(!Array.isArray(row)||row.length!==4||!(row[2] instanceof MString))throw new Error('invalid toast row');
      const result={x:Number(row[0]),y:Number(row[1]),text:row[2].text,role:Number(row[3])};
      if(!Number.isInteger(result.x)||!Number.isInteger(result.y)||!Number.isInteger(result.role)||
          result.x<0||result.y<0||result.y>=this.text.rows||result.x+[...result.text].length>this.text.cols||
          result.text.length>96||result.role<0||result.role>3)throw new Error('invalid toast paint bounds');
      return result;
    });
    const key=JSON.stringify(paint),changed=this.dirty||key!==this.frameKey;
    this.next=result[1]===false?Infinity:Number(result[1]);this.count=Number(result[2]);
    if(changed){
      this.text.backgroundColor=null;this.text.clear();
      for(const row of paint) {
        for(const [i,c] of [...row.text].entries()){
          this.text.setCell(row.x+i,row.y,(c.codePointAt(0)??0)>255?'?':c);
          this.text.setCellColor(row.x+i,row.y,[color.white,color.lightCyan,color.yellow,color.lightRed][row.role]??color.white,color.darkGray);
        }
      }
      this.frameKey=key;this.dirty=true;
    }
    return changed;
  }
  nextWakeDelay(){return Math.max(0,this.next-this.now());}
  /** @param {CanvasRenderingContext2D} ctx @param {import('./page.js').PageLike} page */
  render(ctx,page){if(this.frameKey!=='[]')this.text.render(ctx,page);}
  clearDirty(){this.dirty=false;this.text.clearDirty();}
  dispose(){this.disposed=true;this.text.clear();}
}
