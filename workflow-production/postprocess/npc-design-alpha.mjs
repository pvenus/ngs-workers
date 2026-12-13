import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {npcDirectPngShape,npcDirectFrameLimit} from '../image/npc-direct-image.mjs';
import {fixedMotionHttp} from './preset-video-ports.mjs';
import {exact} from '../image/vendor/planner-f24d23a/planner.mjs';

const exec=promisify(execFile);
const entry=fileURLToPath(new URL('./npc-design-matte.py',import.meta.url));
const absolute=p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p;

export async function createNpcDesignCutout({configPath,modelPinsPath,workerSource}){
 if(![configPath,modelPinsPath,workerSource].every(absolute))throw Error('NPC_DESIGN_MATTE_CONFIG');
 const {FRAME_ALPHA_PYTHON:python,FRAME_ALPHA_MODULE_ROOT:moduleRoot,FRAME_ALPHA_MATTING_MODEL:model}=
  JSON.parse(await readFile(configPath,'utf8'));
 const pin=JSON.parse(await readFile(modelPinsPath,'utf8'))['ZhengPeng7/BiRefNet-matting'];
 if(![python,moduleRoot,model].every(absolute)||pin?.path!==model)throw Error('NPC_DESIGN_MATTE_CONFIG');
 await Promise.all([access(python,constants.X_OK),...([model,moduleRoot,workerSource,entry].map(p=>access(p,constants.R_OK)))]);
 const env={HOME:process.env.HOME??'/tmp',PATH:'/usr/bin:/bin',
  PYTHONPATH:[workerSource,moduleRoot].join(delimiter),HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',
  PYTHONDONTWRITEBYTECODE:'1',FRAME_ALPHA_MATTING_MODEL:model};
 return async function cutoutNpcDesign(original,{signal}={}){
  signal?.throwIfAborted();
  const {width,height}=npcDirectPngShape(original);
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-design-matte-'));
  try{
   const input=join(root,'input.png'),output=join(root,'output.png');
   await writeFile(input,original,{flag:'wx',mode:0o600});
   try{
    await exec(python,['-B',entry,input,output],{env,signal,timeout:30*60*1000,maxBuffer:256*1024,killSignal:'SIGKILL'});
   }catch(error){
    signal?.throwIfAborted();
    throw Error(error?.code===20?'NPC_DESIGN_MATTE_EMPTY':'NPC_DESIGN_MATTE_INFERENCE_FAILED');
   }
   const stat=await lstat(output);
   if(!stat.isFile()||stat.size>npcDirectFrameLimit)throw Error('NPC_DESIGN_MATTE_OUTPUT');
   const png=await readFile(output),dims=npcDirectPngShape(png);
   if(png[25]!==6||dims.width!==width||dims.height!==height)throw Error('NPC_DESIGN_CUTOUT_GEOMETRY');
   return png;
  }finally{await rm(root,{recursive:true,force:true});}
 };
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
