import {validRecordedMargins} from '../postprocess/npc-spritesheet-layout.mjs';
import {lstat,mkdir,mkdtemp,open,readFile,realpath,rename,rm,rmdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
export const hex=/^[a-f0-9]{64}$/u;
export const official=/^request\.official\.[a-f0-9]{64}$/u;
const task=/^workflow\.task\.[a-f0-9]{64}$/u;
const max=8*1024*1024;
const maxScaleOutput=17*1024*1024;
export const need=(ok,message='NPC_SPRITESHEET_BINDING_INVALID')=>{if(!ok)throw Error(message);};
export const spriteDirections=Object.freeze(['n','ne','e','se','s','sw','w','nw']);
export const spriteVariants=Object.freeze(['quarter','pixel']);
const signature=Buffer.from('89504e470d0a1a0a','hex');
export function validRawPng(raw) {
 return Buffer.isBuffer(raw)&&raw.length>=57&&raw.length<=max&&raw.subarray(0,8).equals(signature)&&
  raw.readUInt32BE(8)===13&&raw.toString('ascii',12,16)==='IHDR'&&raw.readUInt32BE(16)>0&&raw.readUInt32BE(20)>0&&
  raw.readUInt32BE(16)<=4096&&raw.readUInt32BE(20)<=4096&&raw.readUInt32BE(16)*raw.readUInt32BE(20)<=8_388_608;
}
async function privateDir(path,create=false){
 if(create)try{await mkdir(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=await lstat(path);
 need(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&await realpath(path)===path,'NPC_SPRITESHEET_CHECKPOINT_PATH');
}
async function sync(path){const h=await open(path,'r');try{await h.sync();}finally{await h.close();}}
async function file(path,max){
 const s=await lstat(path);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.size>0&&s.size<=max);
 const b=await readFile(path);need(b.length===s.size);return b;
}
export function spriteCheckpoint(root){
 const route=async(oid,id,create=false)=>{
  need(official.test(oid)&&task.test(id));
  const p=join(root,oid);
  await privateDir(root,create);await privateDir(p,create);
  return [p,join(p,id)];
 };
 const isV2v=input=>Object.hasOwn(input,'v2vItemId');
 const binding=(claim,input,referenceSha256,bytes,motionReference,marginByFrame)=>({
  id:claim.officialRequestId,taskId:claim.taskId,payloadSha256:claim.payloadSha256,
  direction:input.direction,variant:input.variant,referenceSha256,sha256:sha(bytes),bytes:bytes.length,
  ...(motionReference?{motionReferenceSha256:sha(motionReference),motionReferenceBytes:motionReference.length,marginByFrame}:{})
 });
 const ref=record=>'sprite.transient.'+sha(canonical(record));
 async function read(claim,input,expected){
  const [,folder]=await route(claim.officialRequestId,claim.taskId);
  await privateDir(folder);
  const raw=await file(join(folder,'raw.png'),max);
  const stored=await file(join(folder,'manifest.json'),8192);
  const data=JSON.parse(stored);
  if(isV2v(input))need(hex.test(data.motionReferenceSha256??'')&&validRecordedMargins(data.marginByFrame),'NPC_SPRITESHEET_V2V_ALIGNMENT_REFERENCE_MISSING');
  const motionReference=isV2v(input)?await file(join(folder,'motion-reference.png'),max):undefined;
  need(validRawPng(raw)&&hex.test(data.referenceSha256)&&
   (!motionReference||validRawPng(motionReference))&&
   canonical(binding(claim,input,data.referenceSha256,raw,motionReference,data.marginByFrame))===stored.toString()&&(!expected||ref(data)===expected),'NPC_SPRITESHEET_CHECKPOINT_HASH');
  return {raw,motionReference,marginByFrame:data.marginByFrame,referenceSha256:data.referenceSha256,reference:ref(data)};
 }
 // Bind each completed AI pass to the authenticated direction checkpoint and
 // the exact ordered input bytes. A save retry resumes without running SeedVR2 again.
 async function upscalePass({claim,predecessor,frames,width,height,render,signal}){
  const outputWidth=width*2,outputHeight=height*2;
  need(width===height&&[256,512,1024].includes(width)&&Array.isArray(frames)&&frames.length===16&&
    typeof predecessor.result_ref==='string'&&/^sprite\.transient\.[a-f0-9]{64}$/u.test(predecessor.result_ref),
    'NPC_SPRITESHEET_SCALE_CHECKPOINT_INPUT');
  const [,rootPath]=await route(claim.officialRequestId,predecessor.task_id);
  await privateDir(rootPath);
  const folder=join(rootPath,'scale-'+outputWidth);
  const source={taskId:claim.taskId,payloadSha256:claim.payloadSha256,predecessor:predecessor.result_ref,
   input:frames.map(sha),width:outputWidth,height:outputHeight};
  const name=i=>'frame-'+i+'.png';
  const valid=buf=>buf.length>=57&&buf.length<=maxScaleOutput&&buf.subarray(0,8).equals(signature)&&
   buf.readUInt32BE(8)===13&&buf.toString('ascii',12,16)==='IHDR'&&buf.readUInt32BE(16)===outputWidth&&
   buf.readUInt32BE(20)===outputHeight&&buf[24]===8&&buf[25]===6;
  const recover=async()=>{
   try{await privateDir(folder);}catch(error){if(error.code==='ENOENT')return null;throw error;}
   const stored=await file(join(folder,'manifest.json'),8192);
   const outputs=[];
   for(let i=0;i<16;i++){
    signal?.throwIfAborted();
    const buf=await file(join(folder,name(i)),maxScaleOutput);
    need(valid(buf),'NPC_SPRITESHEET_SCALE_CHECKPOINT_OUTPUT');
    outputs.push(buf);
   }
   need(stored.equals(Buffer.from(canonical({...source,output:outputs.map(sha)}))),'NPC_SPRITESHEET_SCALE_CHECKPOINT_HASH');
   return outputs;
  };
  const cached=await recover();
  if(cached)return cached;
  const outputs=await render({frames,width,height,outputWidth,outputHeight,signal});
  need(Array.isArray(outputs)&&outputs.length===16&&outputs.every(valid),'NPC_SPRITESHEET_SCALE_CHECKPOINT_OUTPUT');
  const tmp=await mkdtemp(join(rootPath,'.scale-pending-'));
  try{
   for(let i=0;i<16;i++){
    signal?.throwIfAborted();
    await writeFile(join(tmp,name(i)),outputs[i],{flag:'wx',mode:0o600,flush:true});
   }
   await writeFile(join(tmp,'manifest.json'),canonical({...source,output:outputs.map(sha)}),{flag:'wx',mode:0o600,flush:true});
   await sync(tmp);signal?.throwIfAborted();
   await rename(tmp,folder);await sync(rootPath);
   return outputs;
  }finally{await rm(tmp,{recursive:true,force:true});}
 }
 return {read,upscalePass,async put(claim,input,referenceSha256,raw,signal,motionReference,marginByFrame){
  need(validRawPng(raw)&&hex.test(referenceSha256),'NPC_SPRITESHEET_RAW_PNG_INVALID');
  need(isV2v(input)?validRawPng(motionReference)&&validRecordedMargins(marginByFrame):motionReference===undefined&&marginByFrame===undefined,'NPC_SPRITESHEET_V2V_ALIGNMENT_REFERENCE_INVALID');
  const [parent,folder]=await route(claim.officialRequestId,claim.taskId,true);
  try{return (await read(claim,input)).reference;}catch(e){if(e.code!=='ENOENT')throw e;}
  const tmp=await mkdtemp(join(parent,'.pending-'));
  try{
   const record=binding(claim,input,referenceSha256,raw,motionReference,marginByFrame);
   if(motionReference)await writeFile(join(tmp,'motion-reference.png'),motionReference,{flag:'wx',mode:0o600,flush:true});
   for(const [name,v] of [['raw.png',raw],['manifest.json',canonical(record)]])await writeFile(join(tmp,name),v,{flag:'wx',mode:0o600,flush:true});
   await sync(tmp);signal?.throwIfAborted();
   await rename(tmp,folder);await sync(parent);
   return ref(record);
  }finally{await rm(tmp,{recursive:true,force:true});}
 },async release(claim){
  const [parent,folder]=await route(claim.officialRequestId,claim.taskId);
  await privateDir(folder);await rm(folder,{recursive:true});await sync(parent);
  try{await rmdir(parent);}catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e;}
 }};
}
