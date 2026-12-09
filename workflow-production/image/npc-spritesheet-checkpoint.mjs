import {v2vSheetGeometry} from './npc-v2v-geometry.mjs';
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
 const binding=(claim,input)=>({
  id:claim.officialRequestId,taskId:claim.taskId,payloadSha256:claim.payloadSha256,
  direction:input.direction,variant:input.variant,
 });
 const ref=record=>'sprite.transient.'+sha(canonical(record));
 const pngPin=raw=>({sha256:sha(raw),bytes:raw.length});
 const fits=(raw,w,h)=>validRawPng(raw)&&raw.readUInt32BE(16)===w&&raw.readUInt32BE(20)===h&&raw[24]===8&&raw[25]===6;
 async function openRecord(claim){
  const [,folder]=await route(claim.officialRequestId,claim.taskId);
  await privateDir(folder);
  const text=(await file(join(folder,'manifest.json'),8192)).toString(),record=JSON.parse(text);
  return {folder,text,record};
 }
 function verify(actual,text,expected){
  need(canonical(actual)===text&&(!expected||ref(actual)===expected),'NPC_SPRITESHEET_CHECKPOINT_HASH');
 }
 async function persist(claim,record,files,signal,verifyExisting){
  const [parent,folder]=await route(claim.officialRequestId,claim.taskId,true);
  try{return (await verifyExisting()).reference;}catch(e){if(e.code!=='ENOENT')throw e;}
  const tmp=await mkdtemp(join(parent,'.pending-'));
  try{
   for(const [name,v] of [...files,['manifest.json',canonical(record)]])
    await writeFile(join(tmp,name),v,{flag:'wx',mode:0o600,flush:true});
   await sync(tmp);signal?.throwIfAborted();
   await rename(tmp,folder);await sync(parent);
   return ref(record);
  }finally{await rm(tmp,{recursive:true,force:true});}
 }
 async function read(claim,input,expected){
  const {folder,text,record}=await openRecord(claim);
  const raw=await file(join(folder,'raw.png'),max);
  need(validRawPng(raw)&&hex.test(record.referenceSha256),'NPC_SPRITESHEET_CHECKPOINT_HASH');
  verify({...binding(claim,input),referenceSha256:record.referenceSha256,...pngPin(raw)},text,expected);
  return {raw,referenceSha256:record.referenceSha256,reference:ref(record)};
 }
 async function readPrepare(claim,input,expected){
  const {folder,text,record}=await openRecord(claim);
  const portrait=await file(join(folder,'portrait.png'),max),guide=await file(join(folder,'guide.png'),max);
  const {width,height}=v2vSheetGeometry(1,input.v2vFrameCount??16);
  need(validRawPng(portrait)&&fits(guide,width,height),'NPC_SPRITESHEET_PREPARE_CHECKPOINT_INVALID');
  verify({...binding(claim,input),stage:'prepare',portrait:pngPin(portrait),guide:pngPin(guide)},text,expected);
  return {portrait,guide,referenceSha256:record.portrait.sha256,reference:ref(record)};
 }
 return {read,readPrepare,async put(claim,input,referenceSha256,raw,signal){
  need(validRawPng(raw)&&hex.test(referenceSha256),'NPC_SPRITESHEET_RAW_PNG_INVALID');
  return persist(claim,{...binding(claim,input),referenceSha256,...pngPin(raw)},[['raw.png',raw]],signal,()=>read(claim,input));
 },async putPrepare(claim,input,{portrait,guide},signal){
  const {width,height}=v2vSheetGeometry(1,input.v2vFrameCount??16);
  need(validRawPng(portrait)&&fits(guide,width,height),'NPC_SPRITESHEET_PREPARE_CHECKPOINT_INVALID');
  return persist(claim,{...binding(claim,input),stage:'prepare',portrait:pngPin(portrait),guide:pngPin(guide)},
   [['portrait.png',portrait],['guide.png',guide]],signal,()=>readPrepare(claim,input));
 },async release(claim){
  const [parent,folder]=await route(claim.officialRequestId,claim.taskId);
  await privateDir(folder);await rm(folder,{recursive:true});await sync(parent);
  try{await rmdir(parent);}catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e;}
 }};
}
