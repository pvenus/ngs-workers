import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {npcDirectPngShape,npcDirectFrameLimit} from '../image/npc-direct-image.mjs';
import {fixedMotionHttp} from './preset-video-ports.mjs';
import {exact} from '../image/vendor/planner-f24d23a/planner.mjs';

const exec=promisify(execFile), ffmpegDefault='/opt/homebrew/bin/ffmpeg';
export async function cutoutNpcDesign(original,{signal,ffmpeg=ffmpegDefault}={}){
 const {width,height}=npcDirectPngShape(original);
 const root=await mkdtemp(join(tmpdir(),'ngs-npc-design-cutout-'));
 try{
  const input=join(root,'input.png'),output=join(root,'output.png');
  await writeFile(input,original,{flag:'wx',mode:0o600});
  const common=['-nostdin','-v','error','-threads','1'];
  const run=(args,maxBuffer=65536)=>exec(ffmpeg,args,{signal,timeout:60000,maxBuffer,encoding:'buffer'});
  // colorkey uses RGB distance to the required solid backing, preserves soft
  // edges and never rewrites the original or changes canvas geometry.
  await run([...common,'-i',input,'-frames:v','1','-filter_threads','1','-vf',
    'format=rgba,colorkey=0x00ff00:0.28:0.12,despill=type=green:mix=0.45:expand=0.0',
    '-pix_fmt','rgba','-compression_level','8','-threads','1',output]);
  const png=await readFile(output),dims=npcDirectPngShape(png);
  if(png[25]!==6||dims.width!==width||dims.height!==height)throw Error('NPC_DESIGN_CUTOUT_GEOMETRY');
  const {stdout:alpha}=await run([...common,'-i',output,'-frames:v','1','-vf','alphaextract',
   '-pix_fmt','gray','-threads','1','-f','rawvideo','pipe:1'],width*height+1024);
  let clear=0,opaque=0,borderClear=0;
  for(let i=0;i<alpha.length;i++){
   if(alpha[i]===0){clear++;if(i<width||i>=alpha.length-width||i%width===0||i%width===width-1)borderClear++;}
   else if(alpha[i]>=250)opaque++;
  }
  if(alpha.length!==width*height||[0,width-1,alpha.length-width,alpha.length-1].some(i=>alpha[i]!==0)||
     clear*10<alpha.length||opaque*100<alpha.length||borderClear*10<9*(2*width+2*height-4))
   throw Error('NPC_DESIGN_CUTOUT_NOT_ISOLATED');
  return png;
 }finally{await rm(root,{recursive:true,force:true});}
}

export function npcDesignAlphaPorts({transport=fixedMotionHttp}={}){
 const route='/v1/npcs/ownership/workflow-design/alpha';
 const json=async(suffix,body,signal,timeout,limit)=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(
  await transport(route+suffix,{body,signal,timeout,limit,type:'application/json'})));
 return {
  async ready(signal){try{const r=await json('/readiness',undefined,signal,5000,4096);
   return exact(r,['enabled','schemaVersion'])&&r.enabled===true&&r.schemaVersion==='workflow.npc-design-remove-background';
  }catch{return false;}},
  read:(claim,signal)=>json('/read',{claim},signal,15000,4*Math.ceil(npcDirectFrameLimit/3)+4096),
  publish:(claim,artifact)=>json('',{claim,artifact},undefined,120000,4096),
  reconcile:(claim,signal)=>json('/reconcile',{claim},signal,10000,4096),
 };
}
