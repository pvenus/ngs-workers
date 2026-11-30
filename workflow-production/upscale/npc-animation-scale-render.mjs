import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,writeFile,readFile,mkdir} from 'node:fs/promises';

const exec=promisify(execFile),helper=fileURLToPath(new URL('./npc-animation-scale-image.py',import.meta.url));
const grid=n=>Math.max(128,Math.ceil(n/32)*32);
export function createNpcAnimationUpscaler(python,upscale){
 return async ({frames,width,height,outputWidth,outputHeight,signal})=>{
  const w=grid(width),h=grid(height);
  if(w>2048||h>2048)throw Error('NPC_ANIMATION_SCALE_GEOMETRY_INVALID');
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-scale-up-'));
  const path=(type,i)=>join(root,type+'-'+i+'.png'),args=(mode,x,y)=>['-I','-B',helper,mode,root,frames.length,width,height,x,y].map(String);
  try{
   await Promise.all(frames.map((bytes,i)=>writeFile(path('source',i),bytes,{mode:0o600,flag:'wx'})));
   await exec(python,args('prepare',w,h),{signal,timeout:120000,maxBuffer:16384});
   const images=await Promise.all(frames.map((_,i)=>readFile(path('output',i))));
   while(images.length<8)images.push(images.at(-1)); // Native graph uses repeated private input only for short runs.
   const dir=join(root,'model');await mkdir(dir,{mode:0o700});
   const result=await upscale({dir,output:{width:w,height:h,fps:24,frames:images},profile:'npc-scale',signal});
   if(result?.width!==w*2||result.height!==h*2||result.frames?.length!==images.length)throw Error('NPC_ANIMATION_SCALE_OUTPUT_INVALID');
   await Promise.all(frames.map((_,i)=>writeFile(path('model',i),result.frames[i],{mode:0o600,flag:'wx'})));
   await exec(python,args('up',outputWidth,outputHeight),{signal,timeout:120000,maxBuffer:16384});
   return await Promise.all(frames.map((_,i)=>readFile(path('output',i))));
  }finally{await rm(root,{recursive:true,force:true});}
 };
}
