import {retrySqliteBusy,isSqliteBusyExhausted,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {assertDatabasePath,protectSchema,documentTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';
import {mapTypes,mapStage,mapRoot,mapCanonical,mapFields,validMapRequest} from './map-contract.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const immutable=`task_id=? AND official_request_id=? AND worker_type='document' AND task_key=? AND task_type=?
 AND coalesce(depends_on_task_id,'')=? AND result_ref IS NULL`;
const workflowId=(oid,key)=>'workflow.task.'+sha(mapCanonical([oid,key]));
export async function runMapFromPath({dbPath,taskId,officialRequestId,operation,pds,signal}){
 const key=mapStage,predecessor='';
 if(!mapTypes.includes(operation)||taskId!==workflowId(officialRequestId,key))throw Error('MAP_TASK_INVALID');
 assertDatabasePath(dbPath);
 if(signal?.aborted)return {state:'stopping'};
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');protectSchema(db);
  const scope=[taskId,officialRequestId,key,operation,predecessor];
  let claim,p;
  db.exec('BEGIN IMMEDIATE');
  try{
   const row=db.prepare(`SELECT t.task_input,r.payload,r.payload_sha256,t.updated_at,r.registered_at,r.schema_version
    FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    WHERE ${immutable.replaceAll('official_request_id=?','t.official_request_id=?')}
    AND r.project_id='binari' AND r.request_type=t.task_type AND r.state='planned' AND r.reason IS NULL AND ${documentTaskEligibleSql(db)}`).get(...scope);
   if(!row){db.exec('COMMIT');return {state:'not_claimable',taskId};}
   p=JSON.parse(row.payload);
   if(!validMapRequest(p,operation)||p.schemaVersion!==row.schema_version||mapCanonical(p)!==row.payload||row.task_input!==row.payload||sha(row.payload)!==row.payload_sha256)
    throw Error('MAP_TASK_BINDING_INVALID');
   const claimStamp=Math.max(Date.now(),row.updated_at+1,row.registered_at);
   if(!Number.isSafeInteger(claimStamp))throw Error('MAP_TASK_BINDING_INVALID');
   const n=db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql} WHERE ${immutable} AND updated_at=?`).run(claimStamp,...scope,row.updated_at);
   if(n.changes!==1)throw Error('MAP_CLAIM_CHANGED');
   claim={taskId,officialRequestId,projectId:'binari',claimStamp,payloadSha256:row.payload_sha256};
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  try{
   signal?.throwIfAborted();
   const resultRef='binari/'+mapRoot+'/'+(p.mapId??officialRequestId)+'/'+((p.expectedRevision??0)+1)+'.json';
   const receipt=await pds.publishMap(claim,p.graph);
   if(!mapFields(receipt,['ok','resultRef'])||receipt.ok!==true||receipt.resultRef!==resultRef)throw Error('MAP_SAVE_NOT_CONFIRMED');
   return await retrySqliteBusy(()=>{
    db.exec('BEGIN IMMEDIATE');
    try{
     const n=db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
      WHERE ${immutable} AND status='running' AND updated_at=? AND EXISTS (SELECT 1 FROM workflow_runs r WHERE
      r.official_request_id=workflow_tasks.official_request_id AND r.state='planned' AND r.reason IS NULL AND r.payload_sha256=?)`)
      .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),...scope,claim.claimStamp,claim.payloadSha256);
     if(n.changes!==1){db.exec('ROLLBACK');return {state:'not_claimable',taskId};}
     db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return {state:'completed',taskId,resultRef};
   },taskId);
  }catch(e){
   if(isSqliteBusyExhausted(e))return {state:'requires_reconciliation',taskId,code:'WORKFLOW_SQLITE_BUSY_EXHAUSTED'};
   const failed=markWorkflowTaskFailed(db,{...claim,workerType:'document',error:e});
   return {state:failed?'failed':'not_claimable',taskId,code:/^MAP_[A-Z_]+$/.test(e?.message)?e.message:'MAP_WORKFLOW_FAILED'};
  }
 }finally{db.close();}
}
