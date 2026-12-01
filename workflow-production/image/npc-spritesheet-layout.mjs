// Pack native ImageGen sprites into uniform transparent cells without resampling artwork.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';

const run=promisify(execFile);
const signature=Buffer.from('89504e470d0a1a0a','hex'), maxBytes=8*1024*1024;
const cellWidth=448, cellHeight=352, xAnchor=224, yAnchor=319;
const columns=3,rows=3;
export const npcSheetGeometry=Object.freeze({width:cellWidth*columns,height:cellHeight*rows,columns,rows,frameCount:columns*rows});
const bad=code=>Error('NPC_SPRITESHEET_'+code);
export function pngSheetShape(raw,{rgba=true}={}){
 if(!Buffer.isBuffer(raw)||raw.length<57||raw.length>maxBytes||!raw.subarray(0,8).equals(signature)||
    raw.readUInt32BE(8)!==13||raw.toString('ascii',12,16)!=='IHDR'||
    (rgba&&(raw[24]!==8||raw[25]!==6)))throw bad('PNG_INVALID');
 const width=raw.readUInt32BE(16),height=raw.readUInt32BE(20);
 if(width<1||height<1||width>4096||height>4096||width*height>8_388_608)throw bad('PNG_SIZE_INVALID');
 return {width,height};
}

function axes(pixel,w,h,x0,x1,y0,y1,axis){
 const scan=axis==='y'?new Uint32Array(h):new Uint32Array(w);
 for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(pixel[(y*w+x)*4+3]>=125)scan[axis==='y'?y:x]++;
 return scan;
}
function bounds(scan,count){
 const size=scan.length, splits=[0],unit=size/count;
 for(let i=1;i<count;i++){
  const mid=Math.round(unit*i);
  const window=Math.round(unit*.15);
  // One isolated border pixel is tolerable, but not a blade/character crossing cells.
  let best=null,score=Infinity;
  for(let p=mid-window;p<=mid+window;p++){
   const strength=scan[p-1]+scan[p]+scan[p+1];
   if(strength>3)continue;
   const rank=strength*100+Math.abs(mid-p);
   if(rank<score){score=rank;best=p;}
  }
  if(best===null)throw bad('POSES_OVERLAP');
  splits.push(best);
 }
 return [...splits,size];
}

export function packSpriteRgba(pixel,w,h){
 if(!Buffer.isBuffer(pixel)||pixel.length!==w*h*4||w<500||h<400)throw bad('SOURCE_LAYOUT_INVALID');
 const ys=bounds(axes(pixel,w,h,0,w,0,h,'y'),rows);
 const out=Buffer.alloc(npcSheetGeometry.width*npcSheetGeometry.height*4);
 for(let row=0;row<rows;row++){
  const xs=bounds(axes(pixel,w,h,0,w,ys[row],ys[row+1],'x'),columns);
  for(let col=0;col<columns;col++){
   let minX=w,minY=h,maxX=-1,maxY=-1,sole=-1,solid=0;
   for(let y=ys[row];y<ys[row+1];y++)for(let x=xs[col];x<xs[col+1];x++){
    const alpha=pixel[(y*w+x)*4+3];
    if(alpha>=48){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);}
    if(alpha>=170){sole=y;solid++;}
   }
   if(solid<256||maxX-minX<24||maxY-minY<35||sole<0)throw bad('MISSING_FRAME');
   if(minX<=xs[col]||maxX>=xs[col+1]-1||minY<=ys[row]||maxY>=ys[row+1]-1)throw bad('FRAME_EDGE_CLIPPED');
   const boot=[];
   for(let y=Math.max(ys[row],sole-5);y<=sole;y++)for(let x=minX;x<=maxX;x++)
    if(pixel[(y*w+x)*4+3]>=180)boot.push(x);
   if(!boot.length)throw bad('ANCHOR_MISSING');
   boot.sort((a,b)=>a-b);const foot=boot[Math.floor(boot.length/2)];
   const xOffset=xAnchor-foot,yOffset=yAnchor-sole;
   minX-=2;minY-=2;maxX+=2;maxY+=2;
   if(minX<0||minY<0||maxX>=w||maxY>=h||minX+xOffset<4||minY+yOffset<4||
    maxX+xOffset>=cellWidth-4||maxY+yOffset>=cellHeight-4)throw bad('FRAME_MARGIN_INVALID');
   for(let y=minY;y<=maxY;y++){
    const target=((row*cellHeight+y+yOffset)*npcSheetGeometry.width+col*cellWidth+minX+xOffset)*4;
    pixel.copy(out,target,(y*w+minX)*4,(y*w+maxX+1)*4);
   }
  }
 }
 return out;
}

export async function packSpritesheet(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width:w,height:h}=pngSheetShape(raw), d=await mkdtemp(join(tmpdir(),'npc-spritesheet-'));
 try{
  const src=join(d,'generated.png'), buf=join(d,'rgba'), dst=join(d,'sheet.png');
  await writeFile(src,raw,{flag:'wx',mode:0o600});
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-i',src,'-frames:v','1','-f','rawvideo',
    '-pix_fmt','rgba','-threads','1','pipe:1'],{signal,timeout:30000,maxBuffer:w*h*4+4096,encoding:'buffer'});
  await writeFile(buf,packSpriteRgba(stdout,w,h),{flag:'wx',mode:0o600});
  await run(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pixel_format','rgba','-video_size',npcSheetGeometry.width+'x'+npcSheetGeometry.height,'-i',buf,
   '-frames:v','1','-pix_fmt','rgba','-threads','1','-compression_level','8',dst],{signal,timeout:30000,maxBuffer:65536});
  const packed=await readFile(dst),shape=pngSheetShape(packed);
  if(shape.width!==npcSheetGeometry.width||shape.height!==npcSheetGeometry.height)throw bad('OUTPUT_LAYOUT_INVALID');
  return packed;
 }finally{await rm(d,{recursive:true,force:true});}
}
