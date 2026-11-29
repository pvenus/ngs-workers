import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {access,mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';

const exec=promisify(execFile),helper=fileURLToPath(new URL('./npc-animation-scale-image.py',import.meta.url));
export async function createNpcAnimationDownscaler(configPath){
 const {FRAME_ALPHA_PYTHON:python}=JSON.parse(await readFile(configPath,'utf8'));
 if(typeof python!=='string'||!isAbsolute(python))throw Error('NPC_ANIMATION_SCALE_RUNTIME_INVALID');
 await Promise.all([access(python),access(helper)]);
 return async ({frames,width,height,outputWidth,outputHeight,pixelPostprocess,signal})=>{
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-scale-down-'));
  const path=(type,i)=>join(root,type+'-'+i+'.png');
  try{
   await Promise.all(frames.map((bytes,i)=>writeFile(path('source',i),bytes,{mode:0o600,flag:'wx'})));
   await exec(python,['-I','-B',helper,pixelPostprocess?'pixel':'down',root,frames.length,width,height,outputWidth,outputHeight].map(String),
    {signal,timeout:120000,maxBuffer:16384});
   return await Promise.all(frames.map((_,i)=>readFile(path('output',i))));
  }finally{await rm(root,{recursive:true,force:true});}
 };
}
