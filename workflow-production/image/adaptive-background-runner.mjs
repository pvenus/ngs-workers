import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {assertDatabasePath,protectSchema,nextWorkflowTaskFromPath,oldestRunnable,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
const family='background.layer.decompose';
const stages=['source','plan','separate','publish'];
export const adaptiveBackgroundOperations=Object.freeze(stages.map(s=>family+'.'+s));
const key=s=>'background_layer_adaptive_'+s;
const hash=v=>createHash('sha256').update(v).digest('hex');
const oid=x=>typeof x==='string'&&/^request\.official\.[a-f0-9]{64}$/u.test(x);
const hexd=x=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x);
const id=(requestId,s)=>'workflow.task.'+hash(JSON.stringify([requestId,family,key(s)]));
const expect=(v,reason='BACKGROUND_ADAPTIVE_CLAIM_INVALID')=>{if(!v)throw Error(reason);};
const checkpoint=(bundle,s)=>'ngs-private:background-layer-decompose/'+bundle+'/'+s;
export function nextAdaptiveBackgroundImage(dbPath){
 return oldestRunnable(dbPath,stages.map((s,i)=>{
  const operation=family+'.'+s;
  const c=nextWorkflowTaskFromPath(dbPath,{workerType:'image',taskType:operation,taskKey:key(s),predecessorKey:i?key(stages[i-1]):null});
  return c&&{...c,operation};
 }))[0]??null;
}
function claimRow(db,requestId,taskId,operation,stamp){
 const filter=stamp===undefined?workflowTaskEligibleSql(db,'t'):"t.status='running' AND t.updated_at=?";
 const r=db.prepare(`SELECT r.request_type,r.schema_version,r.payload,r.payload_sha256,r.registered_at,t.*
  FROM workflow_runs r JOIN workflow_tasks t USING(official_request_id)
  WHERE r.state='planned' AND r.reason IS NULL AND t.official_request_id=? AND t.task_id=? AND t.result_ref IS NULL AND ${filter}`)
  .get(requestId,taskId,...(stamp===undefined?[]:[stamp]));
 if(!r)return null;
 const stage=operation?.slice(family.length+1),i=stages.indexOf(stage);
 const input=JSON.parse(r.task_input),data=JSON.parse(r.payload);
 const bundleId='background.layers.'+hash(JSON.stringify([family,requestId]));
 expect(i>=0&&operation===family+'.'+stage&&r.request_type===family&&r.schema_version==='ngs.background-layer-decompose.v1'&&
  hash(r.payload)===r.payload_sha256&&data.schemaVersion===r.schema_version&&data.projectId==='binari'&&r.worker_type==='image'&&
  r.task_key===key(stage)&&r.task_type===operation&&taskId===id(requestId,stage)&&input.bundleId===bundleId&&input.stage===stage&&
  r.depends_on_task_id===(i?id(requestId,stages[i-1]):null)&&Object.keys(r).filter(k=>k.startsWith('depends_on_task_id_')).every(k=>r[k]===null));
 if(i){
  const prior=db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(r.depends_on_task_id,requestId);
  expect(prior?.status==='completed'&&prior.result_ref===checkpoint(bundleId,stages[i-1]),'BACKGROUND_ADAPTIVE_PREDECESSOR_UNCONFIRMED');
 }else expect(JSON.stringify(input.reuse)===JSON.stringify(data.source));
 return {stage,bundleId,data,r};
}
function tx(db,fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
export async function runAdaptiveBackgroundImage({dbPath,officialRequestId,taskId,operation,adaptiveStages,adaptivePorts,signal}){
 const requestId=officialRequestId;
 expect(oid(requestId)&&/^workflow\.task\.[a-f0-9]{64}$/u.test(taskId)&&adaptiveBackgroundOperations.includes(operation));
 expect(adaptivePorts&&['read','stage','reconcile'].every(k=>typeof adaptivePorts[k]==='function'),'BACKGROUND_ADAPTIVE_RUNTIME_UNAVAILABLE');
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const held=tx(db,()=>{
   const view=claimRow(db,requestId,taskId,operation);
   if(!view)return null;
   const stamp=Math.max(view.r.updated_at+1,Date.now());
   const match=db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
    WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
    .run(stamp,taskId,requestId,view.r.updated_at).changes;
   expect(match===1);return {...view,claim:{officialRequestId:requestId,taskId,projectId:'binari',payloadSha256:view.r.payload_sha256,claimStamp:stamp}};
  });
  if(!held)return {state:'not_claimable',taskId};
  const {claim,stage,bundleId,data}=held;
  const current=()=>expect(claimRow(db,requestId,taskId,operation,claim.claimStamp));
  let sent=false;
  try{
   const input=await adaptivePorts.read(claim,signal);
   expect(input?.requestId===requestId&&input.bundleId===bundleId&&input.stage===stage&&input.brief===data.scene);
   let result;
   if(stage==='source'&&data.source!==null){
    expect(input.pinned?.sha256===data.source.sha256&&Buffer.isBuffer(input.pinned.bytes)&&hash(input.pinned.bytes)===data.source.sha256);
    result={requestId,stage,sha256:input.pinned.sha256,bytes:input.pinned.bytes};
   }else if(stage==='source'){
    result=await adaptiveStages.source({requestId,stage,title:data.title,brief:data.scene,design:input.design},{signal});
   }else if(stage==='plan'){
    result=await adaptiveStages.plan({requestId,stage,brief:data.scene,sourceSha256:input.source?.sha256},input.source,{signal});
   }else if(stage==='publish'){
    result={requestId,stage,sourceSha256:input.source?.sha256};
   }else{
    expect(input.plan?.sourceSha256===input.source?.sha256&&Buffer.isBuffer(input.source?.bytes)&&hash(input.source.bytes)===input.source.sha256);
    result=await adaptiveStages.separate({requestId,stage,title:data.title,scene:data.scene,source:data.source},input,{signal});
   }
   current();signal?.throwIfAborted();
   const sourceSha256=result?.sourceSha256??result?.sha256;
   expect(hexd(sourceSha256)&&(stage==='source'||sourceSha256===input.source?.sha256));
   const resultRef=stage==='publish'?'ngs-private:background-layer-decompose/'+bundleId+'/published':checkpoint(bundleId,stage);
   const confirm=r=>r?.officialRequestId===requestId&&r.bundleId===bundleId&&r.sourceSha256===sourceSha256&&
    (stage==='publish'?r.status==='published'&&hexd(r.manifestSha256)&&r.mismatchedPixels===0:
     r.status==='stored'&&r.stage===stage&&r.resultRef===resultRef);
   let proof;
   sent=true;
   try{proof=await adaptivePorts.stage(claim,result,signal);}catch{}
   if(!confirm(proof)){try{proof=await adaptivePorts.reconcile(claim,signal);}catch{}}
   expect(confirm(proof),'BACKGROUND_ADAPTIVE_STAGE_UNCONFIRMED');
   await retrySqliteBusy(()=>tx(db,()=>{
    current();
    expect(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
      WHERE task_id=? AND official_request_id=? AND updated_at=? AND status='running' AND result_ref IS NULL`)
      .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),taskId,requestId,claim.claimStamp).changes===1);
   }),taskId);
   return {state:'completed',taskId,resultRef};
  }catch(error){
   if(sent)return {state:'save_unconfirmed',taskId,code:'BACKGROUND_ADAPTIVE_STAGE_UNCONFIRMED'};
   const failed=await markWorkflowTaskFailed(db,{...claim,workerType:'image',error});
   return {state:failed?'failed':'not_claimable',taskId,code:'BACKGROUND_ADAPTIVE_IMAGE_FAILED'};
  }
 }finally{db.close();}
}
