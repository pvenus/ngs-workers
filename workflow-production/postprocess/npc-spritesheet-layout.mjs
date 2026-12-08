// Normalize the entire atlas as one image. Never infer or move individual poses.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {alignSpriteRgba} from "./npc-spritesheet-align.mjs";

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
export function translateFrameRgba(pixels,w,h,{x,y}){
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>1024||h>1024||!Buffer.isBuffer(pixels)||pixels.length!==w*h*4||
    !Number.isInteger(x)||!Number.isInteger(y)||Math.abs(x)>w||Math.abs(y)>h)throw bad('EDIT_INPUT_INVALID');
 const out=Buffer.alloc(pixels.length),lo=Math.max(0,-x),hi=Math.min(w,w-x);
 if(lo>=hi)return out;
 for(let j=Math.max(0,-y);j<Math.min(h,h-y);j++)
  pixels.copy(out,((j+y)*w+lo+x)*4,(j*w+lo)*4,(j*w+hi)*4);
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

// Source motion plate: preserve the input aspect ratio in each square cell.
export async function packV2vReferenceSheet(frames,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 if(!Array.isArray(frames)||frames.length!==16)throw bad('V2V_FRAME_COUNT_INVALID');
 const d=await mkdtemp(join(tmpdir(),'npc-v2v-reference-'));
 try{
  await Promise.all(frames.map((bytes,i)=>writeFile(join(d,'frame-'+i+'.png'),bytes,{flag:'wx',mode:0o600})));
  const dst=join(d,'4x4.png');
  await run(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-threads','1','-start_number','0','-i',join(d,'frame-%d.png'),
   '-vf','format=rgba,scale=256:256:force_original_aspect_ratio=decrease:flags=lanczos,pad=256:256:(ow-iw)/2:(oh-ih)/2:color=black@0,tile=4x4',
   '-frames:v','1','-pix_fmt','rgba','-threads','1',dst],{signal,timeout:30000,maxBuffer:65536});
  const result=await readFile(dst), {width,height}=pngSheetShape(result);
  if(width!==1024||height!==1024)throw bad('V2V_REFERENCE_LAYOUT_INVALID');
  return result;
 }finally{await rm(d,{recursive:true,force:true});}
}

// The generator returns a provider-native square (often 1254 px).
// Normalize the complete edit without shifting or individually cropping poses.
export const v2vRolloutGeometry=Object.freeze(nativeGrid(1024,1024));
export function normalizeV2vRgba(bytes,w,h,geometry=v2vRolloutGeometry){
 if(!Buffer.isBuffer(bytes)||!Number.isInteger(w)||w<4||w!==h||bytes.length!==w*h*4||
    geometry.width!==1024||geometry.height!==1024)throw bad('V2V_NORMALIZE_INPUT_INVALID');
 if(w===1024)return bytes;
 // Resize in straight grid coordinates using premultiplied interpolation.
 const out=Buffer.alloc(1024*1024*4);
 const axis=Array.from({length:1024},(_,i)=>{
  const v=Math.max(0,Math.min(w-1,(i+.5)*w/1024-.5));
  const lo=Math.floor(v);
  return [lo,Math.min(lo+1,w-1),v-lo];
 });
 for(let y=0;y<1024;y++){
  const [y0,y1,ty]=axis[y];
  for(let x=0;x<1024;x++){
   const [x0,x1,tx]=axis[x];
   const p00=(y0*w+x0)*4,p10=(y0*w+x1)*4,p01=(y1*w+x0)*4,p11=(y1*w+x1)*4;
   const a00=bytes[p00+3]*(1-tx)*(1-ty),a10=bytes[p10+3]*tx*(1-ty),
     a01=bytes[p01+3]*(1-tx)*ty,a11=bytes[p11+3]*tx*ty;
   const alpha=a00+a10+a01+a11,d=(y*1024+x)*4;
   if(Math.round(alpha)===0)continue;
   for(let k=0;k<3;k++)out[d+k]=Math.round((bytes[p00+k]*a00+bytes[p10+k]*a10+bytes[p01+k]*a01+bytes[p11+k]*a11)/alpha);
   out[d+3]=Math.round(alpha);
  }
 }
 return out;
}
export async function normalizeV2vOutput(raw,{signal,ffmpeg}={}){
 const {width,height}=pngSheetShape(raw);
 if(width!==height||width<4)throw bad('V2V_NORMALIZE_INPUT_INVALID');
 if(width===1024)return raw;
 return packSpritesheet(raw,{signal,ffmpeg,geometry:v2vRolloutGeometry,transform:normalizeV2vRgba});
}

// Bicubic in premultiplied alpha per sprite, so transparent RGB cannot bleed
// into edges or across cells. Clamp reconstruction to premultiplied bounds.
export function upscaleSpriteRgba4x(bytes,w,h){
 if(!Buffer.isBuffer(bytes)||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>256||h>256||bytes.length!==w*h*4)throw bad('V2V_UPSCALE_INPUT_INVALID');
 const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
 const kernel=x=>{x=Math.abs(x);return x<=1?((1.5*x-2.5)*x)*x+1:x<2?((-.5*x+2.5)*x-4)*x+2:0;};
 const axis=n=>Array.from({length:n*4},(_,i)=>{
  const center=(i+.5)/4-.5,start=Math.floor(center)-1;
  return Array.from({length:4},(_,k)=>[clamp(start+k,0,n-1),kernel(center-start-k)]);
 });
 const xs=axis(w),ys=axis(h),ow=w*4,out=Buffer.alloc(ow*h*4*4);
 const horizontal=new Float32Array(ow*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<ow;x++){
  const p=(y*ow+x)*4;
  for(const [sx,weight] of xs[x]){
   const b=(y*w+sx)*4,a=bytes[b+3]*weight;
   horizontal[p]+=bytes[b]*a/255;horizontal[p+1]+=bytes[b+1]*a/255;horizontal[p+2]+=bytes[b+2]*a/255;horizontal[p+3]+=a;
  }
 }
 for(let y=0;y<h*4;y++)for(let x=0;x<ow;x++){
  let r=0,g=0,b=0,a=0;
  for(const [sy,weight] of ys[y]){
   const p=(sy*ow+x)*4;
   r+=horizontal[p]*weight;g+=horizontal[p+1]*weight;b+=horizontal[p+2]*weight;a+=horizontal[p+3]*weight;
  }
  const d=(y*ow+x)*4,alpha=Math.round(clamp(a,0,255));
  if(!alpha)continue;
  out[d]=Math.round(clamp(r/a,0,1)*255);out[d+1]=Math.round(clamp(g/a,0,1)*255);
  out[d+2]=Math.round(clamp(b/a,0,1)*255);out[d+3]=alpha;
 }
 return out;
}
export function upscaleV2vSpritesheet(raw,{geometry,...options}={}){
 const {width,height}=pngSheetShape(raw),g=geometry??nativeGrid(width,height);
 if(g.columns!==4||g.rows!==4||g.frameCount!==16||width%4!==0||height%4!==0||width!==height||width>1024)
  throw bad('V2V_UPSCALE_LAYOUT_INVALID');
 return framePngs(raw,(px,w,h)=>cutSpriteRgba(px,w,h,g).map(cell=>upscaleSpriteRgba4x(cell,w/4,h/4)),(w,h)=>[w,h],options);
}

export async function alignV2vSpritesheet(raw,reference,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const geometry=v2vRolloutGeometry,n=geometry.width,cell=n/4;
 if(!reference)throw bad('V2V_ALIGNMENT_REFERENCE_MISSING');
 for(const png of [raw,reference]){
  const {width,height}=pngSheetShape(png);
  if(width!==n||height!==n)throw bad('V2V_ALIGNMENT_LAYOUT_INVALID');
 }
 const d=await mkdtemp(join(tmpdir(),'npc-sprite-align-'));
 try{
  const path=join(d,'reference.png');
  await writeFile(path,reference,{flag:'wx',mode:0o600});
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-i',path,'-frames:v','1',
   '-f','rawvideo','-pix_fmt','rgba','-threads','1','pipe:1'],
   {signal,timeout:30000,maxBuffer:n*n*4+4096,encoding:'buffer'});
  const targets=cutSpriteRgba(stdout,n,n,geometry);
  return await packSpritesheet(raw,{signal,ffmpeg,geometry,transform:(p,w,h)=>{
   const out=Buffer.alloc(p.length);
   cutSpriteRgba(p,w,h,geometry).forEach((frame,i)=>{
    signal?.throwIfAborted();
    const adjusted=alignSpriteRgba(frame,targets[i],cell,cell,i);
    for(let y=0;y<cell;y++){
     const dst=((Math.floor(i/4)*cell+y)*w+(i%4)*cell)*4;
     adjusted.copy(out,dst,y*cell*4,(y+1)*cell*4);
    }
   });
   return out;
  }});
 }finally{await rm(d,{recursive:true,force:true});}
}
