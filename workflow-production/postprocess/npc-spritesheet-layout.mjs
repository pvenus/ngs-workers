// Normalize the entire atlas as one image. Never infer or move individual poses.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {fitV2vMotionCell,fitV2vDrawingCell} from "./npc-spritesheet-align.mjs";

const run=promisify(execFile);
const signature=Buffer.from('89504e470d0a1a0a','hex'), maxBytes=8*1024*1024;
const cellWidth=448, cellHeight=352;
const columns=3,rows=3;
export const legacySheetGeometry=Object.freeze({width:cellWidth*columns,height:cellHeight*rows,columns,rows,frameCount:columns*rows});
export const npcSheetGeometry=Object.freeze({width:1792,height:1344,columns:4,rows:3,frameCount:12});
export const sheetGeometryForSize=(w,h)=>[npcSheetGeometry,legacySheetGeometry].find(g=>g.width===w&&g.height===h);
export const nativeGrid=(width,height)=>({width,height,columns:4,rows:4,frameCount:16});
const bad=code=>Error('NPC_SPRITESHEET_'+code);
export function pngSheetShape(raw,{rgba=true}={}){
 if(!Buffer.isBuffer(raw)||raw.length<57||raw.length>maxBytes||!raw.subarray(0,8).equals(signature)||
    raw.readUInt32BE(8)!==13||raw.toString('ascii',12,16)!=='IHDR'||
    (rgba&&(raw[24]!==8||raw[25]!==6)))throw bad('PNG_INVALID');
 const width=raw.readUInt32BE(16),height=raw.readUInt32BE(20);
 if(width<1||height<1||width>4096||height>4096||width*height>8_388_608)throw bad('PNG_SIZE_INVALID');
 return {width,height};
}

export function packSpriteRgba(pixel,w,h,geometry=npcSheetGeometry){
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||w>4096||h>4096||
    w*h>8_388_608||!Buffer.isBuffer(pixel)||pixel.length!==w*h*4)throw bad('SOURCE_LAYOUT_INVALID');
 const {width,height}=geometry;
 if(w===width&&h===height)return pixel;
 const scale=Math.min(width/w,height/h);
 const tw=Math.max(1,Math.round(w*scale)),th=Math.max(1,Math.round(h*scale));
 const left=Math.floor((width-tw)/2),top=Math.floor((height-th)/2);
 const out=Buffer.alloc(width*height*4);
 const sx=Array.from({length:tw},(_,x)=>Math.floor((x+0.5)*w/tw)*4);
 for(let y=0;y<th;y++){
  const src=Math.floor((y+0.5)*h/th)*w*4;
  const dst=((y+top)*width+left)*4;
  for(let x=0;x<tw;x++)out.writeUInt32LE(pixel.readUInt32LE(src+sx[x]),dst+x*4);
 }
 return out;
}

export async function packSpritesheet(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg',transform=packSpriteRgba,geometry=npcSheetGeometry}={}){
 const {width:w,height:h}=pngSheetShape(raw), d=await mkdtemp(join(tmpdir(),'npc-spritesheet-'));
 try{
  const src=join(d,'generated.png'), buf=join(d,'rgba'), dst=join(d,'sheet.png');
  await writeFile(src,raw,{flag:'wx',mode:0o600});
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-i',src,'-frames:v','1','-f','rawvideo',
    '-pix_fmt','rgba','-threads','1','pipe:1'],{signal,timeout:30000,maxBuffer:w*h*4+4096,encoding:'buffer'});
  await writeFile(buf,transform(stdout,w,h,geometry),{flag:'wx',mode:0o600});
  await run(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pixel_format','rgba','-video_size',geometry.width+'x'+geometry.height,'-i',buf,
   '-frames:v','1','-pix_fmt','rgba','-threads','1','-compression_level','8',dst],{signal,timeout:30000,maxBuffer:65536});
  const packed=await readFile(dst),shape=pngSheetShape(packed);
  if(shape.width!==geometry.width||shape.height!==geometry.height)throw bad('OUTPUT_LAYOUT_INVALID');
  return packed;
 }finally{await rm(d,{recursive:true,force:true});}
}

export function translateSpriteRgba(pixel,w,h,offsets){
 if(w!==legacySheetGeometry.width||h!==legacySheetGeometry.height||!Buffer.isBuffer(pixel)||pixel.length!==w*h*4||
    !Array.isArray(offsets)||offsets.length!==9||!offsets.every(o=>Number.isInteger(o?.x)&&Number.isInteger(o?.y)&&
    Math.abs(o.x)<=cellWidth&&Math.abs(o.y)<=cellHeight))throw bad('EDIT_INPUT_INVALID');
 const out=Buffer.alloc(pixel.length);
 for(const [i,{x,y}] of offsets.entries()){
  const ox=i%columns*cellWidth,oy=Math.floor(i/columns)*cellHeight;
  const lo=Math.max(0,-x),hi=Math.min(cellWidth,cellWidth-x);
  if(lo>=hi)continue;
  for(let j=Math.max(0,-y);j<Math.min(cellHeight,cellHeight-y);j++){
   const from=((oy+j)*w+ox+lo)*4,to=((oy+j+y)*w+ox+lo+x)*4;
   pixel.copy(out,to,from,from+(hi-lo)*4);
  }
 }
 return out;
}

// Copy cells row-major without detecting subjects, adjusting poses, or touching colors.
export function cutSpriteRgba(pixels,w,h,g=sheetGeometryForSize(w,h)){
 if(!g||g.width!==w||g.height!==h||w<g.columns||h<g.rows||!Buffer.isBuffer(pixels)||pixels.length!==w*h*4)throw bad('SPLIT_LAYOUT_INVALID');
 const cw=Math.floor(w/g.columns),ch=Math.floor(h/g.rows);
 return Array.from({length:g.frameCount},(_,i)=>{
  const frame=Buffer.alloc(cw*ch*4);
  for(let y=0;y<ch;y++){
   const p=((Math.floor(i/g.columns)*ch+y)*w+(i%g.columns)*cw)*4;
   pixels.copy(frame,y*cw*4,p,p+cw*4);
  }
  return frame;
 });
}
export function translateFrameRgba(pixels,w,h,{x,y,scaleX=100,scaleY=100,nearest=false}){
 const percent=n=>Number.isInteger(n)&&n>=25&&n<=400;
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>1024||h>1024||!Buffer.isBuffer(pixels)||pixels.length!==w*h*4||
    !Number.isInteger(x)||!Number.isInteger(y)||Math.abs(x)>w||Math.abs(y)>h||!percent(scaleX)||!percent(scaleY))throw bad('EDIT_INPUT_INVALID');
 const out=Buffer.alloc(pixels.length);
 if(scaleX===100&&scaleY===100){
  const lo=Math.max(0,-x),hi=Math.min(w,w-x);
  if(lo>=hi)return out;
  for(let j=Math.max(0,-y);j<Math.min(h,h-y);j++)
   pixels.copy(out,((j+y)*w+lo+x)*4,(j*w+lo)*4,(j*w+hi)*4);
  return out;
 }
 const dw=Math.max(1,Math.round(w*scaleX/100)),dh=Math.max(1,Math.round(h*scaleY/100));
 const ox=Math.floor((w-dw)/2)+x,oy=Math.floor((h-dh)/2)+y;
 const clamp=(n,max)=>Math.max(0,Math.min(max-1,n));
 for(let j=Math.max(0,oy);j<Math.min(h,oy+dh);j++){
  const v=(j-oy+.5)*h/dh-.5,y0=Math.floor(v),fy=v-y0,ya=clamp(y0,h),yb=clamp(y0+1,h);
  for(let i=Math.max(0,ox);i<Math.min(w,ox+dw);i++){
   const u=(i-ox+.5)*w/dw-.5,p=(j*w+i)*4;
   if(nearest){
    const q=(clamp(Math.floor(v+.5),h)*w+clamp(Math.floor(u+.5),w))*4;
    pixels.copy(out,p,q,q+4);continue;
   }
   const x0=Math.floor(u),fx=u-x0,xa=clamp(x0,w),xb=clamp(x0+1,w);
   const aa=(ya*w+xa)*4,ab=(ya*w+xb)*4,ba=(yb*w+xa)*4,bb=(yb*w+xb)*4;
   const pa=pixels[aa+3]*(1-fx)*(1-fy),pb=pixels[ab+3]*fx*(1-fy),
         pc=pixels[ba+3]*(1-fx)*fy,pd=pixels[bb+3]*fx*fy,alpha=pa+pb+pc+pd;
   out[p+3]=Math.round(alpha);
   if(out[p+3])for(let k=0;k<3;k++)out[p+k]=Math.round((pixels[aa+k]*pa+pixels[ab+k]*pb+pixels[ba+k]*pc+pixels[bb+k]*pd)/alpha);
  }
 }
 return out;
}
async function framePngs(raw,transform,outputSize,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width:w,height:h}=pngSheetShape(raw), d=await mkdtemp(join(tmpdir(),'npc-sprite-frames-'));
 try{
  const src=join(d,'source.png'),channels=join(d,'rgba');
  await writeFile(src,raw,{flag:'wx',mode:0o600});
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-i',src,'-frames:v','1','-f','rawvideo',
    '-pix_fmt','rgba','-threads','1','pipe:1'],{signal,timeout:30000,maxBuffer:w*h*4+4096,encoding:'buffer'});
  const frames=transform(stdout,w,h),[fw,fh]=outputSize(w,h);
  await writeFile(channels,Buffer.concat(frames),{flag:'wx',mode:0o600});
  await run(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pixel_format','rgba','-video_size',fw+'x'+fh,'-i',channels,
    '-frames:v',String(frames.length),'-start_number','0','-pix_fmt','rgba','-threads','1','-compression_level','8',join(d,'frame-%d.png')],{signal,timeout:30000,maxBuffer:65536});
  return await Promise.all(frames.map((_,i)=>readFile(join(d,'frame-'+i+'.png'))));
 }finally{await rm(d,{recursive:true,force:true});}
}
export const cutSpritesheet=(raw,{geometry,...options}={})=>framePngs(raw,(p,w,h)=>cutSpriteRgba(p,w,h,geometry),(w,h)=>{const g=geometry??sheetGeometryForSize(w,h);return [Math.floor(w/g.columns),Math.floor(h/g.rows)];},options);
export const translateFrame=async(raw,offset,options)=>(await framePngs(raw,(bytes,w,h)=>[translateFrameRgba(bytes,w,h,offset)],(w,h)=>[w,h],options))[0];

function writeCellGrid(out,cellBytes,n,cell,i){
 for(let y=0;y<cell;y++){
  const dst=((Math.floor(i/4)*cell+y)*n+(i%4)*cell)*4;
  cellBytes.copy(out,dst,y*cell*4,(y+1)*cell*4);
 }
}
const v2vBaseGeometry={width:2048,height:2048,columns:4,rows:4,frameCount:16};
const v2vHalfGeometry={width:2048,height:1024,columns:4,rows:2,frameCount:8};
const v2vCell=512;
async function tilePngCells(frames,geometry,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg',preserve=true}={}){
 if(!Array.isArray(frames)||frames.length!==geometry.frameCount)throw bad('V2V_FRAME_COUNT_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'npc-v2v-grid-'));
 try {
  await Promise.all(frames.map((raw,i)=>writeFile(join(dir,'frame-'+i+'.png'),raw,{flag:'wx',mode:0o600,signal})));
  const path=join(dir,'sheet.png');
  const filters=['format=rgba',...(preserve?[
   'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos',
   'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0']:[]),'tile='+geometry.columns+'x'+geometry.rows].join(',');
  await run(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-threads','1','-start_number','0','-i',
   join(dir,'frame-%d.png'),'-vf',filters,'-frames:v','1','-pix_fmt','rgba','-threads','1',path],
   {signal,timeout:30000,maxBuffer:65536});
  const out=await readFile(path,{signal}),{width,height}=pngSheetShape(out);
  if(width!==geometry.width||height!==geometry.height)throw bad('V2V_OUTPUT_LAYOUT_INVALID');
  return out;
 }finally{await rm(dir,{recursive:true,force:true});}
}
export async function prepareV2vBaseHalves(frames,{signal,ffmpeg}={}){
 if(!Array.isArray(frames)||frames.length!==16)throw bad('V2V_FRAME_COUNT_INVALID');
 const halves=[],boxes=[];
 for(let half=0;half<2;half++){
  const tiled=await tilePngCells(frames.slice(8*half,8*(half+1)),v2vHalfGeometry,{signal,ffmpeg});
  halves.push(await packSpritesheet(tiled,{signal,ffmpeg,geometry:v2vHalfGeometry,transform:(raw,w,h)=>{
   const target=Buffer.alloc(raw.length);
   cutSpriteRgba(raw,w,h,v2vHalfGeometry).forEach((frame,i)=>{
    signal?.throwIfAborted();
    const {frame:out,box}=fitV2vMotionCell(frame,v2vCell,v2vCell,i+half*8);
    boxes.push(box);writeCellGrid(target,out,w,v2vCell,i);
   });
   return target;
  }}));
 }
 return {halves,boxes};
}
export async function assembleV2vBaseHalves(drafts,boxes,{signal,ffmpeg}={}){
 if(!Array.isArray(drafts)||drafts.length!==2||!Array.isArray(boxes)||boxes.length!==16)throw bad('V2V_HALVES_INVALID');
 const frames=[];
 for(const [half,raw] of drafts.entries()){
  const {width,height}=pngSheetShape(raw);
  if(width<4||height<2)throw bad('V2V_OUTPUT_LAYOUT_INVALID');
  const geometry={width,height,columns:4,rows:2,frameCount:8};
  const cells=await cutSpritesheet(raw,{geometry,signal,ffmpeg});
  // A provider may return 3:2 rather than 2:1. Preserve each cell's shape
  // instead of stretching the entire strip to fit the reference's ratio.
  const squareCells=await tilePngCells(cells,v2vHalfGeometry,{signal,ffmpeg});
  const aligned=await packSpritesheet(squareCells,{signal,ffmpeg,geometry:v2vHalfGeometry,transform:(pixels,w,h)=>{
   const target=Buffer.alloc(pixels.length);
   cutSpriteRgba(pixels,w,h,v2vHalfGeometry).forEach((frame,i)=>{
    signal?.throwIfAborted();
    const out=fitV2vDrawingCell(frame,v2vCell,v2vCell,boxes[8*half+i],8*half+i);
    writeCellGrid(target,out,w,v2vCell,i);
   });
   return target;
  }});
  frames.push(...await cutSpritesheet(aligned,{geometry:v2vHalfGeometry,signal,ffmpeg}));
 }
 return tilePngCells(frames,v2vBaseGeometry,{signal,ffmpeg,preserve:false});
}

// A provider can produce a valid-looking IHDR but a truncated IDAT, or an
// empty cell. Verify those on the individual render task, not on assembly.
export async function verifyV2vRenderedHalf(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width,height}=pngSheetShape(raw);
 if(width<4||height<2)throw bad('HALF_LAYOUT_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'npc-v2v-verify-'));
 try{
  const source=join(dir,'half.png');
  await writeFile(source,raw,{flag:'wx',mode:0o600,signal});
  let pixels;
  try{
   ({stdout:pixels}=await run(ffmpeg,['-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1','-i',source,
    '-frames:v','1','-pix_fmt','rgba','-threads','1','-f','rawvideo','pipe:1'],
    {signal,timeout:30000,maxBuffer:width*height*4+4096,encoding:'buffer'}));
  }catch(error){
   signal?.throwIfAborted();
   if(error.code==='ENOENT')throw bad('HALF_FFMPEG_UNAVAILABLE');
   throw bad('HALF_DECODE_INVALID');
  }
  if(pixels.length!==width*height*4)throw bad('HALF_DECODE_INVALID');
  const cw=Math.floor(width/4),ch=Math.floor(height/2);
  for(let i=0;i<8;i++){
   signal?.throwIfAborted();
   const x=(i%4)*cw,y=Math.floor(i/4)*ch;
   let visible=false,transparent=false;
   for(let j=y;j<y+ch&&!(visible&&transparent);j++)for(let k=x;k<x+cw;k++){
    const alpha=pixels[(j*width+k)*4+3];
    if(alpha>=48)visible=true;
    if(alpha===0)transparent=true;
   }
   if(!visible||!transparent)throw bad('HALF_CELL_'+(i+1)+'_ALPHA_INVALID');
  }
 }finally{await rm(dir,{recursive:true,force:true});}
}
