import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,
 markWorkflowTaskFailed,nextWorkflowTaskFromPath,oldestRunnable} from './workflow-ready.mjs';
import {hasPortraitReadOwner,finishPortraitRead} from './portrait-read-owner.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {packSpritesheet,npcSheetGeometry,pngSheetShape} from './npc-spritesheet-layout.mjs';

export const npcSpritesheetOperation='npc.animation.spritesheet.render';
const requestType='npc.animation.spritesheet',schemaVersion='ngs.npc-animation-spritesheet.v1';
export const spriteDirections=Object.freeze(['n','ne','e','se','s','sw','w','nw']);
const taskKey=direction=>'npc_spritesheet_'+direction;
const taskIdFor=(oid,key)=>'workflow.task.'+sha(canonical([oid,key]));
const hex=/^[a-f0-9]{64}$/u, official=/^request\.official\.[a-f0-9]{64}$/u;
const fields=['schemaVersion','projectId','npcId','name','portraitName','variants','motionPrompt'];
const require=(ok,code='NPC_SPRITESHEET_BINDING_INVALID')=>{if(!ok)throw Error(code);};
const text=(v,n)=>typeof v==='string'&&v.isWellFormed()&&v.length>0&&v===v.trim()&&v.length<=n&&!/[\u0000\u2028\u2029]/u.test(v);
const validPayload=v=>exact(v,fields)&&v.schemaVersion===schemaVersion&&v.projectId==='binari'&&
 typeof v.npcId==='string'&&/^(?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u.test(v.npcId)&&
 text(v.name,90)&&typeof v.portraitName==='string'&&/^(?:standard-(?:idle|combat)|named-[a-z0-9][a-z0-9_-]{0,47})$/u.test(v.portraitName)&&
 text(v.motionPrompt,1000)&&Buffer.byteLength(v.motionPrompt)<=2000&&Array.isArray(v.variants)&&
 v.variants.length>0&&v.variants.length<=2&&new Set(v.variants).size===v.variants.length&&v.variants.every(x=>x==='quarter'||x==='pixel');
const expectedReceipt=(p,oid,d)=>p.projectId+'/npcs/'+p.npcId+'/spritesheets/'+oid+'/'+d+'/metadata.json';

export function nextNpcSpritesheetFromPath(dbPath){
 const ready=spriteDirections.map((d,i)=>nextWorkflowTaskFromPath(dbPath,{workerType:'image',taskKey:taskKey(d),
  taskType:npcSpritesheetOperation,predecessorKey:i?taskKey(spriteDirections[i-1]):null}));
 return oldestRunnable(dbPath,ready)[0]??null;
}

function selectClaim(db,officialRequestId,taskId){
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare(`SELECT r.*,t.task_key,t.task_input,t.depends_on_task_id,t.updated_at AS task_stamp
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE t.official_request_id=? AND t.task_id=? AND t.task_type=? AND t.worker_type='image'
    AND r.request_type=? AND r.state='planned' AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`)
   .get(officialRequestId,taskId,npcSpritesheetOperation,requestType);
  if(!row){db.exec('COMMIT');return null;}
  const p=JSON.parse(row.payload), input=JSON.parse(row.task_input),direction=input?.direction;
  const index=spriteDirections.indexOf(direction);
  require(index>=0&&row.task_key===taskKey(direction)&&taskId===taskIdFor(officialRequestId,row.task_key)&&
   row.depends_on_task_id===(index?taskIdFor(officialRequestId,taskKey(spriteDirections[index-1])):null)&&
   validPayload(p)&&row.project_id===p.projectId&&row.schema_version===schemaVersion&&
   row.payload===canonical(p)&&hex.test(row.payload_sha256)&&sha(row.payload)===row.payload_sha256&&row.task_input===canonical({...p,direction})&&
   Number.isSafeInteger(row.task_stamp)&&row.task_stamp>=0&&row.task_stamp<Number.MAX_SAFE_INTEGER-1);
  const claimStamp=Math.max(Date.now(),row.task_stamp+1),ownerTracked=hasPortraitReadOwner(db);
  require(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${ownerTracked?',portrait_read_owner_pid=?':''}
   WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(claimStamp,...(ownerTracked?[process.pid]:[]),taskId,officialRequestId,row.task_stamp).changes===1);
  db.exec('COMMIT');
  return {row,input,ownerTracked,claim:{officialRequestId,taskId,projectId:p.projectId,npcId:p.npcId,payloadSha256:row.payload_sha256,claimStamp}};
 }catch(e){db.exec('ROLLBACK');throw e;}
}

function validBasis(raw,input){
 const {reference,referenceSha256,...received}=raw??{};
 return exact(raw,[...fields,'direction','reference','referenceSha256'])&&canonical(received)===canonical(input)&&
 exact(reference,['referencePath','sha256','direction','stage'])&&typeof reference.referencePath==='string'&&
 reference.referencePath.startsWith('npcs/'+input.npcId+'/assets/portraits/')&&reference.referencePath.endsWith('.png')&&
 typeof referenceSha256==='string'&&hex.test(referenceSha256)&&reference.sha256===referenceSha256&&
 (reference.direction===input.direction||input.direction==='e'&&reference.direction==='se'||input.direction==='w'&&reference.direction==='sw')&&
 ['original','quarter','pixel','sprite-quarter','sprite-pixel'].includes(reference.stage);
}

function complete(db,record,receipt){
 const {row,claim:{officialRequestId,taskId,claimStamp}}=record;
 require(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
  WHERE official_request_id=? AND task_id=? AND status='running' AND result_ref IS NULL AND updated_at=?
    AND worker_type='image' AND task_type=? AND task_input=?
    AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id
      AND r.state='planned' AND r.payload_sha256=? AND r.request_type=? AND r.registered_at=?)`)
  .run(receipt,Math.max(Date.now(),claimStamp+1),officialRequestId,taskId,claimStamp,npcSpritesheetOperation,row.task_input,
    row.payload_sha256,requestType,row.registered_at).changes===1,'NPC_SPRITESHEET_COMPLETION_CHANGED');
}

export async function runNpcSpritesheetFromPath({dbPath,taskId,officialRequestId,pds,renderSpriteSheet,packSheet=packSpritesheet,signal}){
 require(typeof officialRequestId==='string'&&official.test(officialRequestId)&&spriteDirections.some(d=>taskIdFor(officialRequestId,taskKey(d))===taskId));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  if(signal?.aborted)return {state:'stopping',taskId};
  const record=await retrySqliteBusy(()=>selectClaim(db,officialRequestId,taskId),taskId);
  if(!record)return {state:'not_claimable',taskId};
  const {input,claim}=record;
  let sent=false;
  try{
   const basis=await pds.readNpcSpritesheet(claim,signal);
   require(validBasis(basis,input),'NPC_SPRITESHEET_REFERENCE_UNVERIFIED');
   const ref=await pds.readNpcSpritesheetAsset(claim,signal);
   require(Buffer.isBuffer(ref)&&sha(ref)===basis.referenceSha256,'NPC_SPRITESHEET_REFERENCE_BYTES_CHANGED');
   pngSheetShape(ref,{rgba:false});
   const artifacts=[];
   for(const variant of input.variants){
    if(signal?.aborted)throw Error('NPC_SPRITESHEET_CANCELLED');
    const output=await renderSpriteSheet({npcId:input.npcId,motionPrompt:input.motionPrompt,direction:input.direction,
     referenceDirection:basis.reference.direction,variant,
     reference:{assetId:basis.referenceSha256+'.png',sha256:basis.referenceSha256,base64:ref.toString('base64')}},{signal});
    const packed=await packSheet(output,{signal});
    const size=pngSheetShape(packed);
    require(size.width===npcSheetGeometry.width&&size.height===npcSheetGeometry.height&&packed.length<=5*1024*1024,'NPC_SPRITESHEET_LAYOUT_INVALID');
    artifacts.push({variant,base64:packed.toString('base64'),sha256:sha(packed),bytes:packed.length,...npcSheetGeometry});
   }
   if(signal?.aborted)throw Error('NPC_SPRITESHEET_CANCELLED');
   const resultRef=expectedReceipt(input,officialRequestId,input.direction);
   if(record.ownerTracked)require(await retrySqliteBusy(()=>finishPortraitRead(db,claim),taskId),'NPC_SPRITESHEET_PUBLICATION_CLAIM_CHANGED');
   sent=true;
   // A lost publication acknowledgment may replay the exact same PDS
   // request once. Never generate new art to recover a storage ambiguity.
   let verified=false;
   for(let attempt=0;attempt<2&&!verified;attempt++){
    try{
     const receipt=await pds.publishNpcSpritesheet(claim,basis.referenceSha256,artifacts);
     verified=exact(receipt,['ok','resultRef'])&&receipt.ok===true&&receipt.resultRef===resultRef;
    }catch{}
   }
   require(verified,'NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED');
   await retrySqliteBusy(()=>complete(db,record,resultRef),taskId);
   return {state:'completed',taskId,resultRef};
  }catch(error){
   if(!sent&&await retrySqliteBusy(()=>record.ownerTracked?finishPortraitRead(db,claim,{failed:true}):markWorkflowTaskFailed(db,{...claim,workerType:'image'}),taskId)){
    const code=typeof error?.message==='string'&&/^(?:NPC_SPRITESHEET|WORKFLOW_IMAGE)_[A-Z0-9_]{1,80}$/u.test(error.message)?
     error.message:'NPC_SPRITESHEET_FAILED_BEFORE_PUBLISH';
    return {state:'failed',taskId,code};
   }
   return {state:'requires_reconciliation',taskId,code:'NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED'};
  }
 }finally{db.close();}
}
