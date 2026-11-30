import {createServer} from 'node:net';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir,totalmem} from 'node:os';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

export async function acquireHostSlot(port){
 const server=createServer(socket=>socket.destroy());
 server.listen({host:'127.0.0.1',port,exclusive:true});
 await once(server,'listening');
 return {port:server.address().port,release:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
const base=18078,gate=18079,roles={animation:18080,upscale:18081};
const GiB=2**30;
const shell=promisify(execFile);
export function availableFromVmStat(stdout){
 const size=Number(/page size of (\d+) bytes/.exec(stdout)?.[1]);
 const free=Number(/^Pages free:\s+(\d+)\.$/m.exec(stdout)?.[1]);
 const speculative=Number(/^Pages speculative:\s+(\d+)\.$/m.exec(stdout)?.[1]);
 const inactive=Number(/^Pages inactive:\s+(\d+)\.$/m.exec(stdout)?.[1]);
 return [size,free,speculative,inactive].every(Number.isSafeInteger)&&[4096,16384].includes(size)?
  size*(free+speculative+inactive):0;
}
async function allowNpcPair(){
 if(process.platform!=='darwin'||totalmem()<96*GiB)return false;
 try{
  const [{stdout:vm},{stdout:pressure}]=await Promise.all([shell('/usr/bin/vm_stat',[],{timeout:1000}),
   shell('/usr/bin/memory_pressure',['-Q'],{timeout:1000})]);
  return availableFromVmStat(vm)>=48*GiB&&
    Number(/System-wide memory free percentage:\s+(\d+)%/.exec(pressure)?.[1])>=65;
 }catch{return false;}
}
export async function npcOverlapEnabled(){
 // Operator intent is checked at job boundaries. An ordinary code update,
 // or a partial two-worker rollout, must not inadvertently turn this on.
 const revision=/(?:^|\/)workflows-github-([a-f0-9]{40})\/animation\/model-resource-slot[.]mjs$/.exec(fileURLToPath(import.meta.url))?.[1];
 if(!revision)return false;
 let f;
 try{
  f=await open(join(homedir(),'Workspaces','OPS','runtime','npc-gpu-overlap.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const st=await f.stat();
  if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.nlink!==1||st.size>1024)return false;
  const v=JSON.parse(await f.readFile('utf8'));
  return v?.schemaVersion==='ngs.npc-gpu-overlap.v1'&&v?.revision===revision&&v?.enabled===true;
 }catch{return false;}
 finally{await f?.close();}
}
export function modelScheduler({ports={base,gate,roles},acquire=acquireHostSlot,allowPair=allowNpcPair,wait=delay}={}){
 const take=async port=>{
  try{return await acquire(port);}
  catch(error){if(error?.code==='EADDRINUSE')return null;throw error;}
 };
 const free=async port=>{
  const test=await take(port);
  if(!test)return false;
  await test.release();return true;
 };
 return async ({role,eligible=false,enabled}={})=>{
  if(!Object.hasOwn(ports.roles,role))return take(ports.base);
  enabled??=await npcOverlapEnabled();
  const other=role==='animation'?'upscale':'animation',ownPort=ports.roles[role],otherPort=ports.roles[other];
  const admission=await take(ports.gate);
  if(!admission)return null;
  let primary,own;
  try{
   primary=await take(ports.base);
   if(primary&&!await free(otherPort)){
    // A missing base with a live peer implies unclean exit; keep all new
    // GPU work out until the surviving renderer has released its lane.
    await primary.release();return null;
   }
   if(!enabled||!eligible)return primary;
   if(!primary){
    // A serial/legacy owner doesn't expose a compatible lane lease.
    if(await free(otherPort)||!await allowPair())return null;
    const paired=await take(ownPort);
    return paired?{...paired,paired:true}:null;
   }
   own=await take(ownPort);
   if(!own){await primary.release();return null;}
   return {port:own.port,async quarantine(){
    // Preserve the base fence but prevent new peer admission after loss of native ownership.
    await own.release();
   },async release(){
    // The base owner must keep legacy requests, BGM/TTS canaries and all
    // exclusive lanes out until the last joined GPU process has stopped.
    let drain;
    while(!(drain=await take(ports.gate)))await wait(40);
    try{
     await own.release();
     while(!await free(otherPort))await wait(100);
     await primary.release();
    }finally{await drain.release();}
   }};
  }catch(error){
   await own?.release();await primary?.release();throw error;
  }finally{await admission.release();}
 };
}
export const tryModelResourceSlot=modelScheduler();
