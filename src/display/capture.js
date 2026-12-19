/** Portable F7 capture. No DOM, native canvas, caret or compositor authority. */
import { PixelDisplay } from './pixel.js';
import { TextDisplay } from './text.js';
import { TileDisplay } from './tile.js';
import { SpriteDisplay } from './sprite.js';
import { SolidColorDisplay } from './solid-color.js';
import { rgba } from './color.js';

export const CAPTURE_LIMITS = Object.freeze({ axis:4096, pixels:4194304, visits:16777216 });
/** @typedef {{width:number,height:number,data:Uint8ClampedArray}} Plane */
/** @param {number} width width @param {number} height height */
export function captureSize(width,height) {
  if (!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
      width>4096||height>4096||width*height>4194304) throw new Error('capture dimensions unavailable/excessive');
}
/** @param {unknown} value authorized CPU source @returns {Plane} plane */
function plane(value) {
  const p=/** @type {Plane|null} */(value);
  if (!p) throw new Error('capture needs a CPU image');
  captureSize(p.width,p.height);
  if (!(p.data instanceof Uint8ClampedArray)||p.data.length!==p.width*p.height*4)
    throw new Error('capture needs exact CPU image bytes');
  return p;
}
/** @param {number} x origin @param {number} y origin @param {number} w width
 * @param {number} h height @param {number} width capture width @param {number} height capture height */
function bounds(x,y,w,h,width,height) {
  return [Math.max(0,Math.ceil(x-.5)),Math.max(0,Math.ceil(y-.5)),
    Math.min(width,Math.ceil(x+w-.5)),Math.min(height,Math.ceil(y+h-.5))];
}
/** Validate every source and bound total raster visits before allocating output.
 * @param {import('./display.js').Display} display source @param {number} width width @param {number} height height
 * @returns {()=>Plane} accepted synchronous capture */
export function prepareCapture(display,width,height) {
  captureSize(width,height);
  if (display instanceof PixelDisplay) {
    if (display.width!==width||display.height!==height) throw new Error('pixel capture geometry mismatch');
    return ()=>({width,height,data:display._data.slice()});
  }
  /** @type {((out:PixelDisplay)=>void)[]} */ const draws=[];
  let visits=0;
  /** @param {number[]} b clipped bounds */
  const charge=b=>{
    visits+=Math.max(0,(b[2]??0)-(b[0]??0))*Math.max(0,(b[3]??0)-(b[1]??0));
    if (visits>CAPTURE_LIMITS.visits) throw new Error('capture raster visit quota');
  };
  /** @param {Plane} source CPU plane @param {number} x origin @param {number} y origin
   * @param {number} w width @param {number} h height @param {number} sx source x
   * @param {number} sy source y @param {number} sw source width @param {number} sh source height */
  const rectangle=(source,x,y,w,h,sx,sy,sw,sh)=>{
    const b=bounds(x,y,w,h,width,height);charge(b);
    draws.push(out=>{
      for(let yy=b[1]??0;yy<(b[3]??0);yy++)for(let xx=b[0]??0;xx<(b[2]??0);xx++){
        const u=sx+Math.floor((xx+.5-x)*sw/w),v=sy+Math.floor((yy+.5-y)*sh/h);
        if(u<0||v<0||u>=source.width||v>=source.height)continue;
        const at=(v*source.width+u)*4;
        out.setPixel(xx,yy,rgba(source.data[at]??0,source.data[at+1]??0,source.data[at+2]??0,source.data[at+3]??0));
      }
    });
  };
  if(display instanceof TextDisplay){
    const atlas=display.atlas;
    if(!atlas||atlas.cellWidth!==8||atlas.cellHeight!==12||atlas.columns*atlas.rows<256)
      throw new Error('text capture needs an authorized CP437 8x12 CPU atlas');
    const pixels=plane(atlas.pixels);
    if(pixels.width!==atlas.width||pixels.height!==atlas.height||pixels.width*pixels.height>65536)
      throw new Error('CPU atlas geometry mismatch/quota');
    charge([0,0,width,height]);
    draws.push(out=>{
      for(let row=0;row<display.rows;row++)for(let col=0;col<display.cols;col++){
        const index=row*display._backingCols+col,glyph=display._cells[index]??32;
        const bg=display._bg[index],fg=display._fg[index]??display.color;
        for(let y=0;y<12&&row*12+y<height;y++)for(let x=0;x<8&&col*8+x<width;x++){
          const xx=col*8+x,yy=row*12+y;
          if(bg)out.setPixel(xx,yy,bg);
          if(glyph===32)continue;
          const at=((Math.floor(glyph/atlas.columns)*12+y)*pixels.width+(glyph%atlas.columns)*8+x)*4;
          const alpha=Math.round((pixels.data[at+3]??0)*fg.a/255);
          if(alpha)out.setPixel(xx,yy,rgba(fg.r,fg.g,fg.b,alpha));
        }
      }
    });
  } else if(display instanceof TileDisplay){
    if(display.image){
      const source=plane(display.image),tw=display.tileSize.width,th=display.tileSize.height;
      const cw=display.cellWidth,ch=display.cellHeight,columns=Math.max(1,Math.floor(source.width/tw));
      const rows=Math.max(1,Math.floor(source.height/th));
      const cells=[...display._cells].map(([key,index])=>({p:key.split(',').map(Number),index}));
      if(display.overlap)cells.sort((a,b)=>(a.p[1]??0)-(b.p[1]??0)||(a.p[0]??0)-(b.p[0]??0));
      for(const {p,index} of cells){
        if(index<0||index>=columns*rows)continue;
        const col=p[0]??0,row=p[1]??0;
        const x=display.originX+col*cw+(row%2!==0?display.oddRowOffset*cw:0);
        const y=display.originY+row*ch+(col%2!==0?display.oddColOffset*ch:0);
        rectangle(source,x,y,display.overlap?tw:cw,display.overlap?th:ch,(index%columns)*tw,Math.floor(index/columns)*th,tw,th);
      }
    }
  } else if(display instanceof SpriteDisplay){
    const sprites=display.sortByY?[...display._sprites].sort((a,b)=>a.y-b.y):display._sprites;
    for(const sprite of sprites){
      if(!sprite.visible||!sprite.image)continue;
      const source=plane(sprite.image),box=sprite.bounds;
      if(box.right<0||box.bottom<0||box.left>width||box.top>height)continue;
      const b=bounds(box.left,box.top,box.right-box.left,box.bottom-box.top,width,height);charge(b);
      const radians=sprite.rotation*Math.PI/180;
      const snap=/** @param {number} n */n=>Math.abs(n)<1e-12?0:Math.abs(n-1)<1e-12?1:Math.abs(n+1)<1e-12?-1:n;
      const cos=snap(Math.cos(radians)),sin=snap(Math.sin(radians)),tint=sprite.tint;
      draws.push(out=>{
        for(let yy=b[1]??0;yy<(b[3]??0);yy++)for(let xx=b[0]??0;xx<(b[2]??0);xx++){
          const dx=xx+.5-sprite.x,dy=yy+.5-sprite.y;
          const u=Math.floor((cos*dx+sin*dy)/sprite.scale+source.width/2);
          const v=Math.floor((-sin*dx+cos*dy)/sprite.scale+source.height/2);
          if(u<0||v<0||u>=source.width||v>=source.height)continue;
          const at=(v*source.width+u)*4;
          const channel=/** @param {number} i @param {number} t */(i,t)=>Math.round((source.data[at+i]??0)*t/255);
          out.setPixel(xx,yy,rgba(channel(0,tint?.r??255),channel(1,tint?.g??255),channel(2,tint?.b??255),channel(3,tint?.a??255)));
        }
      });
    }
  } else if(display instanceof SolidColorDisplay){
    draws.push(out=>out.clear(display.color));
  } else if(display.mode!==0)throw new Error('unsupported portable capture mode');
  return ()=>{
    const out=new PixelDisplay({createCanvas:()=>null});
    out.layout({width,height,dpr:1});
    for(const draw of draws)draw(out);
    return {width,height,data:out._data};
  };
}
