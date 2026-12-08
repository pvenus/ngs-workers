import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,
 markWorkflowTaskFailed,nextWorkflowTaskFromPath,oldestRunnable} from './workflow-ready.mjs';
import {saveReservationClearSql,retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {spriteCheckpoint,spriteDirections,spriteVariants,hex,official,need} from './npc-spritesheet-checkpoint.mjs';
export const family='npc.animation.spritesheet';
export const npcSpritesheetOperation=family+'.render',npcSpritePostprocess=family+'.postprocess';
export {spriteDirections};
const taskKey=(d,v,stage='render')=>'npc_spritesheet_'+d+'_'+v+(stage==='render'?'':'_'+stage);
const taskIdFor=(oid,key)=>'workflow.task.'+sha(canonical([oid,key]));
const before=(v,stage)=>stage==='render'?null:stage==='split'&&v==='pixel'?'pixel':'render';
const operationFor=stage=>family+'.'+stage;
const laneFor=stage=>stage==='render'?'image':stage==='upscale'?'upscale':'postprocess';
export function nextSprite(dbPath,stage='render'){
 const lane=laneFor(stage);
 return oldestRunnable(dbPath,spriteDirections.flatMap(d=>spriteVariants.filter(v=>(stage!=='pixel'||v==='pixel')&&(stage!=='upscale'||v==='quarter')).map(v=>nextWorkflowTaskFromPath(dbPath,{
  workerType:lane,taskKey:taskKey(d,v,stage),taskType:operationFor(stage),
  predecessorKey:before(v,stage)?taskKey(d,v,before(v,stage)):null}))))[0]??null;
}
export async function runSprite({dbPath,taskId,officialRequestId,signal,stage='render',perform,
 checkpointRoot=join(homedir(),'Workspaces','Workers','runtime','npc-spritesheet-checkpoints')}){
 need(official.test(officialRequestId??'')&&typeof taskId==='string'&&spriteDirections.some(d=>spriteVariants.some(v=>
  (stage!=='pixel'||v==='pixel')&&taskIdFor(officialRequestId,taskKey(d,v,stage))===taskId)));
 assertDatabasePath(dbPath);const db=new DatabaseSync(dbPath),lane=laneFor(stage),operation=operationFor(stage);
 const transactional=fn=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}};
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');protectSchema(db);
  if(signal?.aborted)return {state:'stopping',taskId};
  const job=await retrySqliteBusy(()=>transactional(()=>{
   const row=db.prepare(`SELECT r.*,t.task_key,t.task_input,t.depends_on_task_id,t.updated_at AS stamp
    FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    WHERE t.official_request_id=? AND t.task_id=? AND t.task_type=? AND t.worker_type=? AND r.request_type=?
     AND r.state='planned' AND r.reason IS NULL AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`)
    .get(officialRequestId,taskId,operation,lane,family);
   if(!row)return null;
   const payload=JSON.parse(row.payload),input=JSON.parse(row.task_input),{direction,variant}=input;
   need(row.project_id==='binari'&&payload.projectId===row.project_id&&row.schema_version==='ngs.npc-animation-spritesheet.v1'&&
    payload.schemaVersion===row.schema_version&&/^(?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u.test(payload.npcId??'')&&
    hex.test(row.payload_sha256)&&sha(row.payload)===row.payload_sha256&&canonical(payload)===row.payload&&
    spriteDirections.includes(direction)&&spriteVariants.includes(variant)&&(Object.hasOwn(payload,'v2vItemId')?typeof payload.v2vItemId==='string'&&variant==='quarter'&&['render','upscale'].includes(stage):stage!=='upscale'&&Array.isArray(payload.variants)&&payload.variants.includes(variant))&&
    row.task_input===canonical({...payload,direction,variant})&&row.task_key===taskKey(direction,variant,stage)&&
    taskId===taskIdFor(officialRequestId,row.task_key)&&row.depends_on_task_id===(before(variant,stage)?taskIdFor(officialRequestId,taskKey(direction,variant,before(variant,stage))):null));
   if(stage==='render'&&Object.hasOwn(payload,'v2vItemId')){
    const finishKey=taskKey(direction,variant,'upscale');
    const successor=db.prepare(`SELECT 1 FROM workflow_tasks WHERE official_request_id=? AND task_id=?
      AND task_key=? AND worker_type='upscale' AND task_type=? AND depends_on_task_id=? AND task_input=?`)
     .get(officialRequestId,taskIdFor(officialRequestId,finishKey),finishKey,operationFor('upscale'),taskId,row.task_input);
    // An old split graph cannot spend ImageGen or quietly fall back to 4×.
    if(!successor)return null;
   }
   const claimStamp=Math.max(Date.now(),row.stamp+1);
   need(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
    WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
    .run(claimStamp,taskId,officialRequestId,row.stamp).changes===1);
   const claim={officialRequestId,taskId,claimStamp,projectId:row.project_id,payloadSha256:row.payload_sha256};
   const parent=before(variant,stage);
   const predecessor=parent?db.prepare("SELECT task_id,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=? AND worker_type=? AND task_type=? AND status='completed'").get(row.depends_on_task_id,officialRequestId,parent==='render'?'image':'postprocess',operationFor(parent)):null;
   if(stage!=='render')need(/^sprite\.transient\.[a-f0-9]{64}$/u.test(predecessor?.result_ref??''));
   return {claim,input,predecessor};
  }),taskId);
  if(!job)return {state:'not_claimable',taskId};
  let publication=false,publicationDiagnostic;const {claim}=job;
  const checkpoint=spriteCheckpoint(checkpointRoot);
  try{
   const resultRef=await perform({...job,checkpoint,markPublication:diagnostic=>{publication=true;publicationDiagnostic=diagnostic;}});
   need(await retrySqliteBusy(()=>db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
    WHERE official_request_id=? AND task_id=? AND worker_type=? AND status='running' AND updated_at=? AND result_ref IS NULL
    AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id AND r.state='planned' AND r.reason IS NULL AND r.payload_sha256=?)`)
    .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),officialRequestId,taskId,lane,claim.claimStamp,claim.payloadSha256).changes===1,taskId),'NPC_SPRITESHEET_COMPLETION_CHANGED');
   if(stage!=='render')await checkpoint.release({...claim,taskId:job.predecessor.task_id}).catch(()=>{});
   return {state:'completed',taskId,resultRef};
  }catch(error){
   const code=typeof error?.message==='string'&&/^(?:NPC_SPRITESHEET|WORKFLOW_IMAGE)_[A-Z0-9_]{1,80}$/u.test(error.message)?error.message:'NPC_SPRITESHEET_EXECUTION_FAILED';
   if(error?.rendererJoined===false)return {state:'requires_reconciliation',rendererStop:'unknown',taskId,code};
   if(publication)return {state:'requires_reconciliation',taskId,code,...(publicationDiagnostic?{diagnostic:publicationDiagnostic}:{})};
   const failed=await retrySqliteBusy(()=>markWorkflowTaskFailed(db,{...claim,workerType:lane,error}),taskId);
   return {state:failed||code==='NPC_SPRITESHEET_PDS_REJECTED'?'failed':'not_claimable',taskId,code,...(code==='NPC_SPRITESHEET_PDS_REJECTED'?{diagnostic:error.diagnostic}:{})};
  }
 }finally{db.close();}
}
