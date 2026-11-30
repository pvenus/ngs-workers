import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {npcAnimationFinalSchema} from './vendor/npc-motion-selection-v1/npc-animation-regenerate-envelope.mjs';
import {matchesMotionTask,selectedMotionBranch} from './vendor/npc-motion-selection-v1/media-branch.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';
import {retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {sequenceCheckpoints} from './sequence-checkpoint.mjs';

const mediaPath='/v1/npcs/ownership/workflow-animation';
const stepTypes={upscale:'npc.animation-render-upscale',finish:'npc.animation-render-finish'};
const id=(oid,key)=>'workflow.task.'+sha(canonical([oid,key]));
const ref=/^npc\.transient\.[a-f0-9]{64}$/u;
const need=(ok,c='NPC_STAGED_TASK_BINDING')=>{if(!ok)throw Error(c);};
const root=join(homedir(),'Workspaces','Workers','runtime','npc-animation-checkpoints');
export const npcCheckpoints=()=>sequenceCheckpoints(root,{npc:true});
function tx(db,f){db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
export function npcStageGraph(db,row,stem){
 need(row.schema_version===npcAnimationFinalSchema&&row.request_type==='npc.animation.generate-named'&&row.project_id==='binari'&&
  row.state==='planned'&&row.reason===null&&sha(row.payload)===row.payload_sha256&&/^motion_[a-f0-9]{16}_(?:n|ne|e|se|s|sw|w|nw)$/u.test(stem));
 const oid=row.official_request_id,rawKey='animation_'+stem;
 const render=selectedMotionBranch(row,rawKey).target;
 const {output,...base}=render.input;
 need(output==='native-png'&&['quarter','pixel'].includes(base.animation?.sourcePresentation));
 const defs={wan:render};
 let prior=render.id;
 for(const [stage,type] of Object.entries(stepTypes)){
  const key='npc_'+stage+'_'+stem;
  defs[stage]={id:id(oid,key),key,type,workerType:'postprocess',dependsOn:prior,input:{...base,stage}};
  prior=defs[stage].id;
 }
 const byStage={};
 for(const [stage,task] of Object.entries(defs)){
  const actual=db.prepare('SELECT * FROM workflow_tasks WHERE official_request_id=? AND task_id=?').get(oid,task.id);
  need(matchesMotionTask(actual,task));byStage[stage]=actual;
 }
 return {base,byStage};
}
function rawManifest(frames,width,height,fps,source){
 need(Number.isSafeInteger(fps)&&fps>0&&fps<=120&&frames.length>=2&&frames.length<=96&&
  Object.keys(source).sort().join(',')==='generationId,portraitAssetId,resultBasisSha256'&&
  /^[a-f0-9]{48}$/u.test(source.generationId)&&/^[a-f0-9]{64}\.png$/u.test(source.portraitAssetId)&&
  /^[a-f0-9]{64}$/u.test(source.resultBasisSha256));
 const signature=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
 return {width,height,masterFps:fps,frameCount:frames.length,source,frames:frames.map((b,index)=>{
  need(Buffer.isBuffer(b)&&b.length>=57&&b.length<=8*1024*1024&&b.subarray(0,16).equals(signature)&&
   b.readUInt32BE(16)===width&&b.readUInt32BE(20)===height,'NPC_STAGED_FRAME_GEOMETRY');
  return {index,bytes:b.length,sha256:sha(b)};
 })};
}
const bind=(dto,stem)=>({requestId:dto.officialRequestId,variant:stem,payloadSha256:dto.payloadSha256});
function commit(db,dto,proof){
 const write=()=>db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?
 WHERE official_request_id=? AND task_id=? AND updated_at=? AND status='running' AND result_ref IS NULL
 AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id AND r.state='planned' AND r.reason IS NULL)`)
 .run(proof,Math.max(Date.now(),dto.claimStamp+1),dto.officialRequestId,dto.taskId,dto.claimStamp);
 return retrySqliteBusy(()=>need(write().changes===1,'NPC_STAGED_CLAIM_CHANGED'),dto.taskId);
}
export async function recoverNpcRender({db,dto,stem,store=npcCheckpoints()}){
 const recorded=await store.read({...bind(dto,stem),stage:'wan',taskId:dto.taskId,optional:true});
 if(!recorded)return false;
 await commit(db,dto,recorded.reference);
 return true;
}
export function sweepNpcCheckpoints(db,store=npcCheckpoints()){
 const terminal=db.prepare(`SELECT 1 FROM workflow_runs r WHERE r.official_request_id=?
  AND r.schema_version='ngs.npc-animation.generate.v4' AND (r.state='not_claimable' OR r.reason IN ('RS_COMPLETED','RS_FAILED'))
  AND NOT EXISTS (SELECT 1 FROM workflow_tasks t WHERE t.official_request_id=r.official_request_id AND
    (t.status='running' OR t.save_started_at IS NOT NULL))`);
 return store.sweepTerminal(id=>Boolean(terminal.get(id)));
}
export async function handoffNpcRender({db,dto,stem,output,source,signal,store=npcCheckpoints()}){
 const own={...bind(dto,stem),stage:'wan',taskId:dto.taskId};
 const current=()=>need(db.prepare(`SELECT 1 FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
  WHERE t.task_id=? AND t.updated_at=? AND t.status='running' AND r.state='planned' AND r.reason IS NULL`).get(dto.taskId,dto.claimStamp));
 const prior=await store.read({...own,optional:true});
 if(prior){await commit(db,dto,prior.reference);return;}
 const manifest=rawManifest(output.frames,768,432,output.fps,source);
 const proof=await store.write({...own,manifest,frames:output.frames,signal,current});
 await commit(db,dto,proof);
}
export function nextNpcStage(dbPath,stage){
 need(Object.hasOwn(stepTypes,stage));assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id taskId,t.official_request_id officialRequestId FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   JOIN workflow_tasks p ON p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id
   WHERE r.state='planned' AND r.reason IS NULL AND r.schema_version=? AND t.task_type=? AND t.worker_type='postprocess'
    AND t.result_ref IS NULL AND p.status='completed' AND p.result_ref GLOB 'npc.transient.*' AND ${workflowTaskEligibleSql(db,'t')}
   ORDER BY r.registered_at,r.official_request_id,t.task_key LIMIT 1`).get(npcAnimationFinalSchema,stepTypes[stage])??null;
 }finally{db.close();}
}
export async function runNpcStage({db,job,stage,render,local,signal,store=npcCheckpoints()}){
 let dto,sent=false,stem;
 try{
  signal.throwIfAborted();
  const lookup=tx(db,()=>{
   const row=db.prepare(`SELECT r.*,t.task_key,t.updated_at stamp,t.status taskStatus FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    WHERE t.task_id=? AND t.official_request_id=? AND t.result_ref IS NULL AND t.worker_type='postprocess' AND t.task_type=?
    AND ${workflowTaskEligibleSql(db,'t')}`).get(job.taskId,job.officialRequestId,stepTypes[stage]);
   if(!row)return null;
   need(row.task_key.startsWith('npc_'+stage+'_'));stem=row.task_key.slice(stage.length+5);
   const {base,byStage}=npcStageGraph(db,row,stem);
   const prev=byStage[stage==='upscale'?'wan':'upscale'];
   need(prev.status==='completed'&&ref.test(prev.result_ref));
   const claimStamp=Math.max(Date.now(),row.stamp+1);
   need(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
    WHERE task_id=? AND status=? AND updated_at=? AND result_ref IS NULL`).run(claimStamp,job.taskId,row.taskStatus,row.stamp).changes===1);
   return {dto:{taskId:job.taskId,officialRequestId:job.officialRequestId,claimStamp,projectId:'binari',npcId:base.npcId,payloadSha256:row.payload_sha256},prev,base};
  });
  if(!lookup)return {state:'stale'};
  dto=lookup.dto;
  const own={...bind(dto,stem),stage,taskId:dto.taskId},parent={...bind(dto,stem),stage:stage==='upscale'?'wan':'upscale',
   taskId:lookup.prev.task_id,expectedRef:lookup.prev.result_ref};
  const prior=await store.read(parent),{source}=prior.manifest;
  if(stage==='upscale'){
   const recorded=await store.read({...own,optional:true});
   const proof=recorded?.reference??await (async()=>{
    const frames=[];
    for(let i=0;i<prior.output.frames.length;i+=32){
     const batch=prior.output.frames.slice(i,i+32);
     const up=await render({frames:batch,width:768,height:432,outputWidth:1536,outputHeight:864,signal});
     need(up.length===batch.length);frames.push(...up);
    }
    const manifest=rawManifest(frames,1536,864,prior.output.fps,source);
    const current=()=>need(db.prepare(`SELECT 1 FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
     WHERE t.task_id=? AND t.updated_at=? AND t.status='running' AND r.state='planned' AND r.reason IS NULL`).get(dto.taskId,dto.claimStamp));
    return store.write({...own,manifest,frames,current,signal});
   })();
   await commit(db,dto,proof);
   await store.release(parent).catch(()=>{}); // DB receipt remains available to PDS authority.
   return {state:'completed',taskId:job.taskId};
  }
  const frames=await render(prior.output,lookup.base.animation.sourcePresentation,signal);
  rawManifest(frames,384,216,prior.output.fps,source);
  need(frames.length===prior.output.frames.length);
  signal.throwIfAborted();
  sent=true;
  const ack=await local(mediaPath+'/finish',{body:{claim:dto,artifact:{width:384,height:216,fps:prior.output.fps,source,
   frames:frames.map(b=>b.toString('base64'))}},signal,timeout:180000});
  need(ack?.ok===true);
  await store.release(parent).catch(()=>{});
  return {state:'handed_off',taskId:job.taskId};
 }catch(e){
  if(dto&&!sent)try{markWorkflowTaskFailed(db,{...dto,workerType:'postprocess'});}catch{}
  return {state:sent?'requires_reconciliation':dto?'failed':'stale',taskId:job.taskId,
   ...(e?.rendererJoined===false?{rendererStop:'unknown'}:{}),
   code:/^[A-Z0-9_]+$/u.test(e?.message??'')?e.message:'NPC_STAGED_PROCESSING_FAILED'};
 }
}
