import {v2vSheetGeometry} from '../image/npc-v2v-geometry.mjs';
export {v2vSheetGeometry};
// Normalize the entire atlas as one image. Never infer or move individual poses.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {fitV2vMotionSequence} from "./npc-spritesheet-align.mjs";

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
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1','-i',src,'-frames:v','1','-f','rawvideo',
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
export function spriteFrameSize(w,h,g,squareFrames=false){
 const cw=Math.floor(w/g.columns),ch=Math.floor(h/g.rows),side=Math.max(cw,ch);
 return squareFrames?[side,side]:[cw,ch];
}
function padSquareFrames(frames,w,h){
 if(w===h)return frames;
 const side=Math.max(w,h),x=Math.floor((side-w)/2),y=Math.floor((side-h)/2);
 return frames.map(frame=>{
  const out=Buffer.alloc(side*side*4);
  for(let i=0;i<h;i++)frame.copy(out,((i+y)*side+x)*4,i*w*4,(i+1)*w*4);
  return out;
 });
}
export const cutSpritesheet=(raw,{geometry,squareFrames=false,...options}={})=>framePngs(raw,(p,w,h)=>{
 const g=geometry??sheetGeometryForSize(w,h),frames=cutSpriteRgba(p,w,h,g);
 return squareFrames?padSquareFrames(frames,...spriteFrameSize(w,h,g)):frames;
},(w,h)=>spriteFrameSize(w,h,geometry??sheetGeometryForSize(w,h),squareFrames),options);
export const translateFrame=async(raw,offset,options)=>(await framePngs(raw,(bytes,w,h)=>[translateFrameRgba(bytes,w,h,offset)],(w,h)=>[w,h],options))[0];

function writeCellGrid(out,cellBytes,w,cw,ch,columns,i){
 for(let y=0;y<ch;y++){
  const dst=((Math.floor(i/columns)*ch+y)*w+(i%columns)*cw)*4;
  cellBytes.copy(out,dst,y*cw*4,(y+1)*cw*4);
 }
}
export async function prepareV2vBaseSheet(frames,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg',frameCount=16}={}){
 const g=v2vSheetGeometry(1,frameCount),cw=Math.floor(g.width/g.columns),ch=Math.floor(g.height/g.rows);
 if(!Array.isArray(frames)||frames.length!==g.frameCount)throw bad('V2V_FRAME_COUNT_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'npc-v2v-grid-'));
 try{
  const {width,height}=pngSheetShape(frames[0],{rgba:false});
  const decoded=[];
  // Decode in native coordinates. Do not resize and remeasure inside target cells.
  const source=join(dir,'source.png');
  for(const raw of frames){
   signal?.throwIfAborted();
   const shape=pngSheetShape(raw,{rgba:false});
   if(shape.width!==width||shape.height!==height)throw bad('V2V_FRAME_SIZE_CHANGED');
   await writeFile(source,raw,{mode:0o600,signal});
   const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1','-i',source,
    '-frames:v','1','-pix_fmt','rgba','-threads','1','-f','rawvideo','pipe:1'],
    {signal,timeout:30000,maxBuffer:width*height*4+4096,encoding:'buffer'});
   if(stdout.length!==width*height*4)throw bad('V2V_FRAME_DECODE_INVALID');
   decoded.push(stdout);
  }
  // The original direction is fit once across all poses in both axes together.
  const {frames:fitted}=fitV2vMotionSequence(decoded,width,height,{signal,outputWidth:cw,outputHeight:ch});
  const atlas=Buffer.alloc(g.width*g.height*4);
  fitted.forEach((frame,i)=>{signal?.throwIfAborted();writeCellGrid(atlas,frame,g.width,cw,ch,g.columns,i);});
  const channels=join(dir,'atlas.rgba'), path=join(dir,'sheet.png');
  await writeFile(channels,atlas,{flag:'wx',mode:0o600,signal});
  await run(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pixel_format','rgba','-video_size',g.width+'x'+g.height,
   '-i',channels,'-frames:v','1','-threads','1','-pix_fmt','rgba',path],{signal,timeout:30000,maxBuffer:65536});
  return await readFile(path,{signal});
 }finally{await rm(dir,{recursive:true,force:true});}
}

// Preserve the provider grid using mathematically equal source cells, then
// letterbox each complete cell at the ONE common scale. Clamp interpolation
// to a cell so transparent edges cannot pick up pixels from a neighboring pose.
export function normalizeV2vCellGrid(pixel,w,h,geometry){
 const {width,height,columns,rows}=geometry;
 const dx=width/columns,dy=height/rows,sx=w/columns,sy=h/rows;
 if(!Buffer.isBuffer(pixel)||pixel.length!==w*h*4||sx<1||sy<1||dx!==dy||!Number.isSafeInteger(dx))throw bad('SHEET_LAYOUT_INVALID');
 const factor=Math.min(dx/sx,dy/sy),scale=1/factor;
 const out=Buffer.alloc(width*height*4);
 const offsets=(count,sourceExtent,sourceStep,cellSize)=>Array.from({length:count},(_,i)=>{
  const low=Math.floor(i*sourceExtent/count),high=Math.floor((i+1)*sourceExtent/count)-1;
  return Array.from({length:cellSize},(_,j)=>{
   const rel=sourceStep/2+(j+.5-cellSize/2)*scale;
   if(rel<0||rel>=sourceStep)return null;
   const f=i*sourceStep+rel-.5,p=Math.floor(f);
   return [Math.max(low,Math.min(high,p)),Math.max(low,Math.min(high,p+1)),f-p];
  });
 });
 const cx=offsets(columns,w,sx,dx),cy=offsets(rows,h,sy,dy);
 for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
  for(let j=0;j<dy;j++){
   if(!cy[row][j])continue;
   const [ya,yb,fy]=cy[row][j];
   const dst=((row*dy+j)*width+col*dx)*4;
   for(let i=0;i<dx;i++){
    if(!cx[col][i])continue;
    const [xa,xb,fx]=cx[col][i],p=dst+i*4;
    const aa=(ya*w+xa)*4,ab=(ya*w+xb)*4,ba=(yb*w+xa)*4,bb=(yb*w+xb)*4;
    const pa=pixel[aa+3]*(1-fx)*(1-fy),pb=pixel[ab+3]*fx*(1-fy),
          pc=pixel[ba+3]*(1-fx)*fy,pd=pixel[bb+3]*fx*fy,alpha=pa+pb+pc+pd;
    out[p+3]=Math.round(alpha);
    if(out[p+3])for(let k=0;k<3;k++)out[p+k]=Math.round((pixel[aa+k]*pa+pixel[ab+k]*pb+pixel[ba+k]*pc+pixel[bb+k]*pd)/alpha);
   }
  }
 }
 return out;
}
// ImageGen picks its own raster size. Preserve grid and pose geometry by
// scaling the complete matching-aspect atlas in one pass, never recentering individual cells.
export async function normalizeV2vRenderedSheet(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg',frameCount=16}={}){
 const geometry=v2vSheetGeometry(1,frameCount),{width:expectedWidth,height:expectedHeight}=geometry,{width,height}=pngSheetShape(raw);
 if(width<geometry.columns||height<geometry.rows)
  throw Object.assign(bad('SHEET_LAYOUT_INVALID'),{sheetDimensions:{width,height,expectedWidth,expectedHeight}});
 if(width===expectedWidth&&height===expectedHeight)return raw;
 if(width*expectedHeight!==height*expectedWidth){
  try{return await packSpritesheet(raw,{signal,ffmpeg,geometry,transform:normalizeV2vCellGrid});}
  catch(error){
   signal?.throwIfAborted();
   if(error.code==='ENOENT')throw bad('SHEET_FFMPEG_UNAVAILABLE');
   if(error.message?.startsWith('NPC_SPRITESHEET_'))throw error;
   throw bad('SHEET_DECODE_INVALID');
  }
 }
 const dir=await mkdtemp(join(tmpdir(),'npc-v2v-reduce-'));
 try{
  const source=join(dir,'native.png'),target=join(dir,'normalized.png');
  await writeFile(source,raw,{flag:'wx',mode:0o600,signal});
  try{
   await run(ffmpeg,['-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1','-i',source,
    '-filter_threads','1','-vf','format=gbrap,premultiply=inplace=1,scale='+expectedWidth+':'+expectedHeight+':flags=area,unpremultiply=inplace=1,format=rgba',
    '-frames:v','1','-pix_fmt','rgba','-threads','1',target],{signal,timeout:30000,maxBuffer:65536});
  }catch(error){
   signal?.throwIfAborted();
   if(error.code==='ENOENT')throw bad('SHEET_FFMPEG_UNAVAILABLE');
   throw bad('SHEET_DECODE_INVALID');
  }
  const output=await readFile(target,{signal}),shape=pngSheetShape(output);
  if(shape.width!==expectedWidth||shape.height!==expectedHeight)throw bad('SHEET_LAYOUT_INVALID');
  return output;
 }finally{await rm(dir,{recursive:true,force:true});}
}

// A provider can produce a valid-looking IHDR but a truncated IDAT, or an
// empty cell. Verify those before publication, including after upscale.
export async function verifyV2vRenderedSheet(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg',scale=1,frameCount=16}={}){
 const {width,height}=pngSheetShape(raw),g=v2vSheetGeometry(scale,frameCount);
 if(width!==g.width||height!==g.height)
  throw Object.assign(bad('SHEET_LAYOUT_INVALID'),{sheetDimensions:{width,height,expectedWidth:g.width,expectedHeight:g.height}});
 const dir=await mkdtemp(join(tmpdir(),'npc-v2v-verify-'));
 try{
  const source=join(dir,'sheet.png');
  await writeFile(source,raw,{flag:'wx',mode:0o600,signal});
  let pixels;
  try{
   ({stdout:pixels}=await run(ffmpeg,['-nostdin','-v','error','-xerror','-err_detect','explode','-threads','1','-i',source,
    '-frames:v','1','-pix_fmt','rgba','-threads','1','-f','rawvideo','pipe:1'],
    {signal,timeout:30000,maxBuffer:width*height*4+4096,encoding:'buffer'}));
  }catch(error){
   signal?.throwIfAborted();
   if(error.code==='ENOENT')throw bad('SHEET_FFMPEG_UNAVAILABLE');
   throw bad('SHEET_DECODE_INVALID');
  }
  if(pixels.length!==width*height*4)throw bad('SHEET_DECODE_INVALID');
  const cw=Math.floor(width/g.columns),ch=Math.floor(height/g.rows);
  for(let i=0;i<g.frameCount;i++){
   signal?.throwIfAborted();
   const x=(i%g.columns)*cw,y=Math.floor(i/g.columns)*ch;
   let visible=false,transparent=false;
   for(let j=y;j<y+ch&&!(visible&&transparent);j++)for(let k=x;k<x+cw;k++){
    const alpha=pixels[(j*width+k)*4+3];
    if(alpha>=48)visible=true;
    if(alpha===0)transparent=true;
   }
   if(!visible||!transparent)throw bad('SHEET_CELL_'+(i+1)+'_ALPHA_INVALID');
  }
 }finally{await rm(dir,{recursive:true,force:true});}
}
