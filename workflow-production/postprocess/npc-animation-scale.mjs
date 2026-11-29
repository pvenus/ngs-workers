/** Direction-local NPC PNG scaling, with PDS owning all final publication. */
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {assertDatabasePath,protectSchema,nextWorkflowTaskFromPath,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {retrySqliteBusy} from './sqlite-busy-retry.mjs';

export const scaleSchema='ngs.npc-animation-scale.v1';
export const scaleFrameLimit=8*1024*1024;
const directions=['n','ne','e','se','s','sw','w','nw'];
const path='/v1/npcs/ownership/workflow-animation-scale';
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
const id=v=>typeof v==='string'&&/^request\.official\.[a-f0-9]{64}$/u.test(v);
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?
 '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const key=direction=>'npc_animation_scale_'+direction;
const taskIdFor=(oid,direction)=>'workflow.task.'+digest(canonical([oid,key(direction)]));
const worker=mode=>mode==='up'?'animation':'postprocess';
const taskType=mode=>'npc.animation.scale-'+mode;
const requestType=mode=>'npc.animation.'+(mode==='up'?'upscale':'downscale');
const need=(ok,code='NPC_ANIMATION_SCALE_BINDING_INVALID')=>{if(!ok)throw Error(code);};
const fields=['npcId','animationId','expected','pixelPostprocess'];
const validPayload=(v,mode)=>exact(v,['schemaVersion','projectId',...fields])&&v.projectId==='binari'&&v.schemaVersion===scaleSchema&&
 typeof v.npcId==='string'&&/^npc\.[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u.test(v.npcId)&&
 typeof v.animationId==='string'&&/^animation\.[a-f0-9]{64}$/u.test(v.animationId)&&
 exact(v.expected,['officialRequestId','sha256'])&&id(v.expected.officialRequestId)&&hash(v.expected.sha256)&&
 typeof v.pixelPostprocess==='boolean'&&(mode==='down'||!v.pixelPostprocess);
const pngHead=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
function shape(bytes,w,h){
 return Buffer.isBuffer(bytes)&&bytes.length>=57&&bytes.length<=scaleFrameLimit&&bytes.subarray(0,16).equals(pngHead)&&
  bytes.readUInt32BE(16)===w&&bytes.readUInt32BE(20)===h;
}
function validManifest(m,input){
 return m?.schemaVersion==='ngs.animation-native-png-sequence.v1'&&m.npcId===input.npcId&&m.direction===input.direction&&
  Number.isSafeInteger(m.width)&&m.width>0&&m.width<=4096&&Number.isSafeInteger(m.height)&&m.height>0&&m.height<=4096&&
  m.width*m.height<=8_388_608&&Number.isSafeInteger(m.fps)&&m.fps>0&&m.fps<=120&&
  Number.isSafeInteger(m.frameCount)&&m.frameCount>=1&&m.frameCount<=1000&&Array.isArray(m.frames)&&m.frames.length===m.frameCount&&
  m.frames.every((f,i)=>f?.index===i&&hash(f.sha256)&&f.assetId===f.sha256+'.png'&&f.mimeType==='image/png'&&
   Number.isSafeInteger(f.bytes)&&f.bytes>=57&&f.bytes<=scaleFrameLimit);
}
export function npcAnimationScalePorts(transport){
 const call=(suffix,body,signal,maxJsonBytes=4096,timeout=30000)=>transport(path+'/'+suffix,{body,signal,maxJsonBytes,timeout});
 return {ready:async signal=>{try{const p=await call('capability',undefined,signal);
   return exact(p,['enabled','schemaVersion'])&&p.enabled===true&&p.schemaVersion===scaleSchema;}catch{return false;}},
  read:(claim,signal)=>call('read',{claim},signal,2*1024*1024),
  frame:(claim,index,signal)=>call('frame',{claim,index},signal,Math.ceil(scaleFrameLimit/3)*4+4096),
  stage:(claim,item,signal)=>call('stage',{claim,...item},signal,4096,120000),
  publish:(claim,manifest,signal)=>call('publish',{claim,manifest},signal,4096,120000),
 };
}
export function nextNpcAnimationScale(dbPath,mode){
 const candidates=directions.map(direction=>nextWorkflowTaskFromPath(dbPath,{workerType:worker(mode),taskType:taskType(mode),taskKey:key(direction),predecessorKey:null})).filter(Boolean);
 return oldestScaleJob(dbPath,candidates);
}
function oldestScaleJob(dbPath,candidates){
 if(!candidates.length)return null;
 if(candidates.length===1)return candidates[0];
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try{
  const ids=[...new Set(candidates.map(x=>x.officialRequestId))];
  const first=db.prepare(`SELECT official_request_id FROM workflow_runs WHERE official_request_id IN (${ids.map(()=>'?').join(',')}) ORDER BY registered_at,official_request_id LIMIT 1`).get(...ids);
  return candidates.find(x=>x.officialRequestId===first?.official_request_id)??null;
 }finally{db.close();}
}
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');try{const out=fn();db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}
}
function candidate(db,job,mode,stamp){
 const taskSql=stamp===undefined?workflowTaskEligibleSql(db,'t'):"t.status='running' AND t.updated_at=?";
 const row=db.prepare(`SELECT t.*,r.payload,r.payload_sha256,r.registered_at FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
  WHERE r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.request_type=? AND r.schema_version=?
  AND t.task_id=? AND t.official_request_id=? AND t.worker_type=? AND t.task_type=? AND t.result_ref IS NULL
  AND t.depends_on_task_id IS NULL AND ${taskSql}`).get(requestType(mode),scaleSchema,job.taskId,job.officialRequestId,worker(mode),taskType(mode),...(stamp===undefined?[]:[stamp]));
 if(!row)return null;
 const payload=JSON.parse(row.payload),direction=directions.find(d=>key(d)===row.task_key);
 need(direction&&job.taskId===taskIdFor(job.officialRequestId,direction)&&validPayload(payload,mode)&&canonical(payload)===row.payload&&digest(row.payload)===row.payload_sha256);
 const input={...Object.fromEntries(fields.map(k=>[k,payload[k]])),direction};
 need(canonical(input)===row.task_input);
 return {row,input};
}
export async function runNpcAnimationScale({dbPath,officialRequestId,taskId,mode,ports,render,signal}){
 if(signal.aborted)return {state:'stale',taskId};
 need(id(officialRequestId)&&['up','down'].includes(mode)&&directions.some(d=>taskIdFor(officialRequestId,d)===taskId));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);let claim,sent=false,phase='claim';
 try{
  protectSchema(db);db.exec('PRAGMA busy_timeout=5000');
  const found=tx(db,()=>{
   const result=candidate(db,{officialRequestId,taskId},mode);
   if(!result)return null;
   const {row}=result,stamp=Math.max(Date.now(),row.updated_at+1);
   const changed=db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
     WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
    .run(stamp,taskId,officialRequestId,row.updated_at);
   if(changed.changes!==1)return null;
   claim={officialRequestId,projectId:'binari',taskId,payloadSha256:row.payload_sha256,claimStamp:stamp};
   return result;
  });
  if(!found)return {state:'stale',taskId};
  const alive=()=>{signal.throwIfAborted();const next=candidate(db,{officialRequestId,taskId},mode,claim.claimStamp);
   need(next&&next.row.payload===found.row.payload&&next.row.task_input===found.row.task_input);};
  phase='read';
  const value=await ports.read(claim,signal);
  need(exact(value,['input','manifest'])&&canonical(value.input)===canonical(found.input)&&validManifest(value.manifest,found.input),'NPC_ANIMATION_SCALE_SOURCE_INVALID');
  const m=value.manifest,dim=n=>mode==='up'?n*2:Math.max(1,Math.floor(n/4));
  const width=dim(m.width),height=dim(m.height);
  need(width<=4096&&height<=4096&&width*height<=8_388_608,'NPC_ANIMATION_SCALE_GEOMETRY_INVALID');
  const output=[];
  // Bound private staging memory to 32 consecutive source frames; retain native timing metadata.
  for(let start=0;start<m.frameCount;){
   phase='read';
   const frames=[];let sourceBytes=0;
   for(let index=start;index<Math.min(start+32,m.frameCount);index++){
    const nextBytes=m.frames[index].bytes;
    if(frames.length&&sourceBytes+nextBytes>128*1024*1024)break;
    sourceBytes+=nextBytes;
    alive();const source=await ports.frame(claim,index,signal),expected=m.frames[index];
    need(exact(source,['index','sha256','base64'])&&source.index===index&&source.sha256===expected.sha256&&
     typeof source.base64==='string'&&source.base64.length===Math.ceil(expected.bytes/3)*4,'NPC_ANIMATION_SCALE_FRAME_INVALID');
    const bytes=Buffer.from(source.base64,'base64');
    need(bytes.length===expected.bytes&&shape(bytes,m.width,m.height)&&digest(bytes)===expected.sha256,'NPC_ANIMATION_SCALE_FRAME_INVALID');
    frames.push(bytes);
   }
   phase='render';alive();
   const scaled=await render({frames,width:m.width,height:m.height,outputWidth:width,outputHeight:height,pixelPostprocess:found.input.pixelPostprocess,signal});
   need(Array.isArray(scaled)&&scaled.length===frames.length&&scaled.every(bytes=>shape(bytes,width,height)),'NPC_ANIMATION_SCALE_OUTPUT_INVALID');
   phase='stage';
   for(const [i,bytes] of scaled.entries()){
    alive();const index=i+start,sha256=digest(bytes);
    const ack=await ports.stage(claim,{index,sha256,base64:bytes.toString('base64')},signal);
    need(exact(ack,['ok','index','sha256'])&&ack.ok===true&&ack.index===index&&ack.sha256===sha256,'NPC_ANIMATION_SCALE_STAGE_UNCONFIRMED');
    output.push({index,sha256,bytes:bytes.length});
   }
   start+=frames.length;
  }
  phase='publish';alive();sent=true;
  const result=await ports.publish(claim,{width,height,fps:m.fps,frameCount:m.frameCount,frames:output},signal);
  need(exact(result,['ok','resultRef'])&&result.ok===true&&typeof result.resultRef==='string'&&
   /^npc\.animation-scale\.[a-f0-9]{64}$/u.test(result.resultRef),'NPC_ANIMATION_SCALE_PUBLISH_UNCONFIRMED');
  return {state:'handed_off',taskId,phase,resultRef:result.resultRef};
 }catch(error){
  const rendererStop=error?.rendererJoined===false?'unknown':undefined;
  let failed=false;
  if(claim&&!sent){
   try{failed=await retrySqliteBusy(()=>markWorkflowTaskFailed(db,{...claim,workerType:worker(mode)}),taskId);}catch{}
  }
  return {state:failed?'failed':claim?'requires_reconciliation':'stale',taskId,phase,
   code:sent?'NPC_ANIMATION_SCALE_PUBLISH_UNCONFIRMED':error?.message?.startsWith('NPC_ANIMATION_SCALE_')?error.message:'NPC_ANIMATION_SCALE_FAILED',
   ...(rendererStop?{rendererStop}:{})};
 }finally{db.close();}
}
