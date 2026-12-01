// Normalize the entire atlas as one image. Never infer or move individual poses.
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';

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
