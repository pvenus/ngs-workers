import {lstat,mkdir,mkdtemp,open,readFile,realpath,rename,rm,rmdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
export const hex=/^[a-f0-9]{64}$/u;
export const official=/^request\.official\.[a-f0-9]{64}$/u;
const task=/^workflow\.task\.[a-f0-9]{64}$/u;
const max=8*1024*1024;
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
 const binding=(claim,input,referenceSha256,bytes)=>({
  id:claim.officialRequestId,taskId:claim.taskId,payloadSha256:claim.payloadSha256,
  direction:input.direction,variant:input.variant,referenceSha256,sha256:sha(bytes),bytes:bytes.length,
 });
 const ref=record=>'sprite.transient.'+sha(canonical(record));
 async function read(claim,input,expected){
  const [,folder]=await route(claim.officialRequestId,claim.taskId);
  await privateDir(folder);
  const raw=await file(join(folder,'raw.png'),max);
  const stored=await file(join(folder,'manifest.json'),8192);
  const data=JSON.parse(stored);
  need(validRawPng(raw)&&hex.test(data.referenceSha256)&&(!Object.hasOwn(input,'v2vItemId')||
   (raw.readUInt32BE(16)===2048&&raw.readUInt32BE(20)===2048))&&
   canonical(binding(claim,input,data.referenceSha256,raw))===stored.toString()&&(!expected||ref(data)===expected),
   'NPC_SPRITESHEET_CHECKPOINT_HASH');
  return {raw,referenceSha256:data.referenceSha256,reference:ref(data)};
 }
 return {read,async put(claim,input,referenceSha256,raw,signal){
  need(validRawPng(raw)&&hex.test(referenceSha256)&&(!Object.hasOwn(input,'v2vItemId')||
   (raw.readUInt32BE(16)===2048&&raw.readUInt32BE(20)===2048)),'NPC_SPRITESHEET_RAW_PNG_INVALID');
  const [parent,folder]=await route(claim.officialRequestId,claim.taskId,true);
  try{return (await read(claim,input)).reference;}catch(e){if(e.code!=='ENOENT')throw e;}
  const tmp=await mkdtemp(join(parent,'.pending-'));
  try{
   const record=binding(claim,input,referenceSha256,raw);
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
