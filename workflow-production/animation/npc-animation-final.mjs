import {execFile} from 'node:child_process';
import {tmpdir} from 'node:os';

import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';

const exec=promisify(execFile);
const helper=fileURLToPath(new URL('./npc-animation-final.py',import.meta.url));
const png=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
const valid=(b,w,h)=>Buffer.isBuffer(b)&&b.length>=57&&b.length<=8*1024*1024&&
 b.subarray(0,16).equals(png)&&b.readUInt32BE(16)===w&&b.readUInt32BE(20)===h;
const need=(condition,code)=>{if(!condition)throw Error(code);};

// SeedVR2 runs consecutive 32-frame chunks. Pixel color is decided once across
// the entire final-size direction, never independently at a model chunk edge.
export function createFinalNpcAnimation(python,upscale,{run=exec}={}){
 return async ({frames,width,height,presentation,signal})=>{
  need(width===768&&height===432&&['quarter','pixel'].includes(presentation)&&frames.length>=2&&frames.length<=96&&
   frames.every(b=>valid(b,width,height)),'ANIMATION_FINAL_INPUT_INVALID');
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-final-'));
  const size={width:width/2,height:height/2};
  const source=(i)=>join(root,'up-'+i+'.png'),dest=i=>join(root,'final-'+i+'.png');
  const convert=(...args)=>run(python,['-I','-B',helper,root,...args.map(String)],{signal,timeout:120000,maxBuffer:16384});
  try{
   for(let i=0;i<frames.length;i+=32){
    signal.throwIfAborted();
    const inputs=frames.slice(i,i+32);
    const up=await upscale({frames:inputs,width,height,outputWidth:width*2,outputHeight:height*2,signal});
    need(up?.length===inputs.length&&up.every(b=>valid(b,width*2,height*2)),'ANIMATION_FINAL_UPSCALE_INVALID');
    try{
     await Promise.allSettled(up.map((bytes,j)=>writeFile(source(i+j),bytes,{flag:'wx',mode:0o600}))).then(results=>{
      const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
     });
     await convert('resize',i,up.length,width*2,height*2,size.width,size.height);
    }finally{
     await Promise.all(up.map((_,j)=>rm(source(i+j),{force:true})));
    }
   }
   if(presentation==='pixel')await convert('pixel',0,frames.length,0,0,size.width,size.height);
   const final=await Promise.all(frames.map((_,i)=>readFile(dest(i))));
   need(final.every(b=>valid(b,size.width,size.height)),'ANIMATION_FINAL_OUTPUT_INVALID');
   return {...size,frames:final};
  }finally{await rm(root,{recursive:true,force:true});}
 };
}
