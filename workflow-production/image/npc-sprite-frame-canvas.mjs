import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {validRawPng} from './npc-spritesheet-checkpoint.mjs';

const run=promisify(execFile);
const fail=()=>Error('WORKFLOW_IMAGE_SPRITE_FRAME_CANVAS_INVALID');

// This only fits a generated replacement into its existing frame canvas.
export async function fitSpriteFrameCanvas(raw,{width,height,variant,signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}){
 if(!validRawPng(raw)||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||
  width<1||height<1||width>1024||height>1024||!['pixel','quarter'].includes(variant))throw fail();
 const w=raw.readUInt32BE(16),h=raw.readUInt32BE(20);
 const dir=await mkdtemp(join(tmpdir(),'npc-sprite-frame-redraw-'));
 const src=join(dir,'generated.png'),target=join(dir,'frame.png');
 const input=['-nostdin','-v','error','-threads','1','-i'];
 const opts={signal,timeout:30000,maxBuffer:65536,encoding:'buffer'};
 try{
  await writeFile(src,raw,{flag:'wx',mode:0o600});
  const native=w===width&&h===height&&raw[24]===8&&raw[25]===6;
  if(!native){
   const scale=Math.min(width/w,height/h);
   const sw=Math.max(1,Math.round(scale*w)),sh=Math.max(1,Math.round(scale*h));
   const x=Math.floor((width-sw)/2),y=Math.floor((height-sh)/2);
   const fit='format=rgba,scale='+sw+':'+sh+':flags='+(variant==='pixel'?'neighbor':'lanczos')+
    ',pad='+[width,height,x,y].join(':')+':color=black@0,setsar=1';
   await run(ffmpeg,[...input,src,'-frames:v','1','-vf',fit,'-pix_fmt','rgba','-threads','1',target],opts);
  }
  // Check real, useful alpha on the generated sprite (not on padding). A flat
  // opaque canvas transformed to RGBA or a blank PNG are both invalid.
  const {stdout:alpha}=await run(ffmpeg,[...input,src,'-frames:v','1','-vf','format=rgba,alphaextract',
   '-pix_fmt','gray','-f','rawvideo','-threads','1','pipe:1'],{...opts,maxBuffer:w*h+4096});
  if(alpha.length!==w*h||!alpha.includes(0)||!alpha.some(a=>a>0))throw fail();
  const output=native?raw:await readFile(target);
  if(!validRawPng(output)||output[24]!==8||output[25]!==6||
   output.readUInt32BE(16)!==width||output.readUInt32BE(20)!==height)throw fail();
  return output;
 }catch(error){
  if(signal?.aborted)throw Error('WORKFLOW_IMAGE_CANCELLED');
  throw fail();
 }finally{await rm(dir,{recursive:true,force:true});}
}
