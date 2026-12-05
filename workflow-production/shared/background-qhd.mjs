/** Map/background media only. Standalone cinematics retain their 2:1 path. */
import {execFile} from 'node:child_process';
import {lstat,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
const execute=promisify(execFile);
const magic=Buffer.from('89504e470d0a1a0a','hex');
export const backgroundQhdBytes=16*1024*1024;
export const backgroundQhdGeometry=Object.freeze({width:2560,height:1440});
export const backgroundQhdProof=Object.freeze({method:'uniform-resize-v1',...backgroundQhdGeometry});
export const backgroundQhdWan=Object.freeze({width:512,height:288});
export const isBackgroundQhd=(w,h)=>w===backgroundQhdGeometry.width&&h===backgroundQhdGeometry.height;
export const isBackgroundStill=(w,h)=>(w===1536&&h===1024)||isBackgroundQhd(w,h);
export function backgroundPngShape(raw){
 if(!Buffer.isBuffer(raw)||raw.length<57||raw.length>backgroundQhdBytes||!raw.subarray(0,8).equals(magic)||
    raw.readUInt32BE(8)!==13||raw.toString('ascii',12,16)!=='IHDR'||raw[24]!==8||![2,6].includes(raw[25]))
  throw Error('BACKGROUND_QHD_PNG_INVALID');
 return {width:raw.readUInt32BE(16),height:raw.readUInt32BE(20)};
}
export async function resizeBackgroundQhd(source,{pixel=false,providerRounding=false,preserveAlpha=false,signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width,height}=backgroundPngShape(source);
 if(preserveAlpha&&(pixel||source[25]!==6))throw Error('BACKGROUND_QHD_ALPHA_REQUIRED');
 const reject=()=>{throw Object.assign(Error('BACKGROUND_QHD_SOURCE_NOT_16_BY_9'),{width,height});};
 const delta=Math.abs(width*9-height*16);
 // Half a source pixel on the height axis: e.g. 1672×941 is the provider's
 // rounded representation of 1672×940.5. This exception is only for stills.
 if(width<1||height<1||width>4096||height>4096||width*height>8388608||
    delta!==0&&(!providerRounding||delta>8))reject();
 const {width:targetW,height:targetH}=backgroundQhdGeometry;
 const uniform=Math.min(targetW/width,targetH/height);
 const scaledW=Math.round(width*uniform),scaledH=Math.round(height*uniform);
 const dx=targetW-scaledW,dy=targetH-scaledH;
 if(dx<0||dx>2||dy<0||dy>2)reject();
 const x=Math.floor(dx/2),y=Math.floor(dy/2);
 // Quantize the uniformly scaled footprint, then extend its last pixels only
 // into the narrow remainder. No crop, stretch, or visible border.
 const pad=dx||dy?',pad='+[targetW,targetH,x,y].join(':')+',fillborders=left='+x+
  ':right='+(dx-x)+':top='+y+':bottom='+(dy-y)+':mode=smear':'';
 const format=preserveAlpha?'rgba':'rgb24';
 const filter='scale='+scaledW+':'+scaledH+':flags='+(pixel?'neighbor':'lanczos')+
  ',format='+format+',setsar=1'+pad;
 const dir=await mkdtemp(join(tmpdir(),'ngs-map-qhd-'));
 try{
  const input=join(dir,'input.png'),output=join(dir,'output.png');
  await writeFile(input,source,{flag:'wx',mode:0o600});
  if(source[25]===6){
   const alpha=(await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',input,'-frames:v','1','-vf','alphaextract',
    '-pix_fmt','gray','-threads','1','-f','rawvideo','pipe:1'],{signal,timeout:30000,encoding:'buffer',maxBuffer:width*height+4096})).stdout;
   if(alpha.length!==width*height)throw Error('BACKGROUND_QHD_PNG_INVALID');
   if(preserveAlpha){
    if(!alpha.includes(0)||!alpha.some(value=>value>0))throw Error('BACKGROUND_QHD_ALPHA_REQUIRED');
   }else if(alpha.some(value=>value!==255))throw Error('BACKGROUND_QHD_SOURCE_NOT_OPAQUE');
  }
  await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',input,'-frames:v','1',
   '-vf',filter,'-pix_fmt',format,
   '-compression_level','8','-threads','1',output],{signal,timeout:60000,maxBuffer:65536});
  const info=await lstat(output);
  if(!info.isFile()||info.nlink!==1||info.size>backgroundQhdBytes)throw Error('BACKGROUND_QHD_OUTPUT_BYTES');
  const raw=await readFile(output),shape=backgroundPngShape(raw);
  if(!isBackgroundQhd(shape.width,shape.height)||raw[25]!==(preserveAlpha?6:2))throw Error('BACKGROUND_QHD_OUTPUT_GEOMETRY');
  return raw;
 }finally{await rm(dir,{recursive:true,force:true});}
}
