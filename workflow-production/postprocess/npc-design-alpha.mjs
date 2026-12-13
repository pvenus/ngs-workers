import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {npcDirectPngShape,npcDirectFrameLimit} from '../image/npc-direct-image.mjs';
import {fixedMotionHttp} from './preset-video-ports.mjs';
import {exact} from '../image/vendor/planner-f24d23a/planner.mjs';

const exec=promisify(execFile);
const entry=fileURLToPath(new URL('./npc-design-corridor.py',import.meta.url));
const absolute=p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p;

export async function createNpcDesignCutout({configPath,corridorConfigPath}){
 if(!absolute(configPath))throw Error('NPC_DESIGN_CORRIDOR_CONFIG');
 const corridorPath=corridorConfigPath??resolve(dirname(configPath),'..','corridorkey-v2','adapter-config.json');
 if(!absolute(corridorPath))throw Error('NPC_DESIGN_CORRIDOR_CONFIG');
 const {FRAME_ALPHA_PYTHON:python}=JSON.parse(await readFile(configPath,'utf8'));
 const {PROP_CORRIDOR_V2_CLI:cli,PROP_CORRIDOR_V2_MODEL_ROOT:models}=JSON.parse(await readFile(corridorPath,'utf8'));
 if(![python,cli,models].every(absolute))throw Error('NPC_DESIGN_CORRIDOR_CONFIG');
 await Promise.all([access(python,constants.X_OK),access(cli,constants.X_OK),
  access(join(models,'1024x1536-t1'),constants.R_OK),access(entry,constants.R_OK)]);
 const env={HOME:process.env.HOME??'/tmp',PATH:'/usr/bin:/bin',
  HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',PYTHONDONTWRITEBYTECODE:'1'};
 return async function cutoutNpcDesign(original,{signal}={}){
  signal?.throwIfAborted();
  const {width,height}=npcDirectPngShape(original);
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-design-corridor-'));
  try{
   const input=join(root,'input.png'),output=join(root,'output.png');
   await writeFile(input,original,{flag:'wx',mode:0o600});
   const options={env:{...env,TMPDIR:root},signal,timeout:30*60*1000,maxBuffer:256*1024,killSignal:'SIGKILL'};
   const run=async(executable,args,code)=>{
    try{await exec(executable,args,options);}
    catch(error){
     signal?.throwIfAborted();
     throw Error(code==='NPC_DESIGN_CORRIDOR_INPUT'&&error?.code===21?'NPC_DESIGN_OPAQUE_BACKDROP_UNSUPPORTED':code);
    }
   };
   await run(python,['-B',entry,'prepare',root],'NPC_DESIGN_CORRIDOR_INPUT');
   await run(cli,['--input',join(root,'corridor-input'),'--output-dir',join(root,'corridor'),
    '--model-root',models,'--height','1024','--width','1536','--precision','fp32','--hann-chunk','1',
    '--hann-stride','1','--screen','green','--despill-strength','0.10','--image-sequence','--outputs','cutout'],
    'NPC_DESIGN_CORRIDOR_INFERENCE');
   await run(python,['-B',entry,'finish',root],'NPC_DESIGN_CORRIDOR_OUTPUT');
   const stat=await lstat(output);
   if(!stat.isFile()||stat.size>npcDirectFrameLimit)throw Error('NPC_DESIGN_CORRIDOR_OUTPUT');
   const png=await readFile(output),dims=npcDirectPngShape(png);
   if(png[25]!==6||dims.width!==width||dims.height!==height)throw Error('NPC_DESIGN_CUTOUT_GEOMETRY');
   return png;
  }finally{await rm(root,{recursive:true,force:true});}
 };
}

// This path uses only Pillow and never loads the background-removal model.
export async function createNpcOriginalFrame({configPath}){
 if(!absolute(configPath))throw Error('NPC_DESIGN_FRAME_CONFIG');
 const {FRAME_ALPHA_PYTHON:python}=JSON.parse(await readFile(configPath,'utf8'));
 if(!absolute(python))throw Error('NPC_DESIGN_FRAME_CONFIG');
 const frameEntry=fileURLToPath(new URL('./npc-original-frame.py',import.meta.url));
 await Promise.all([access(python,constants.X_OK),access(frameEntry,constants.R_OK)]);
 return async function frameNpcOriginal(raw,{signal}={}){
  signal?.throwIfAborted();npcDirectPngShape(raw);
  const root=await mkdtemp(join(tmpdir(),'ngs-npc-original-frame-'));
  try{
   const input=join(root,'input.png'),output=join(root,'output.png');
   await writeFile(input,raw,{flag:'wx',mode:0o600});
   try{await exec(python,['-B',frameEntry,input,output],{env:{HOME:process.env.HOME??'/tmp',PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1'},signal,timeout:60_000,killSignal:'SIGKILL'});}
   catch{signal?.throwIfAborted();throw Error('NPC_DESIGN_FRAME_FAILED');}
   const stat=await lstat(output);
   if(!stat.isFile()||stat.size>npcDirectFrameLimit)throw Error('NPC_DESIGN_FRAME_OUTPUT');
   return readFile(output);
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
