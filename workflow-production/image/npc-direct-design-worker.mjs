import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,
 markWorkflowTaskFailed,nextWorkflowTaskFromPath} from './workflow-ready.mjs';
import {finishPortraitRead,hasPortraitReadOwner} from './portrait-read-owner.mjs';
import {settleFailure} from './failure-state.mjs';
import {npcDirectFrameLimit,npcDirectPngShape} from './npc-direct-image.mjs';

export const npcDirectDesignOperation='npc.design.generate',npcDirectDesignKey='npc_design_generate';
export const npcDirectDesignSchema='ngs.npc-design-generate';
const idPattern=/^request[.]official[.][a-f0-9]{64}$/u,npcPattern=/^(?:npc|character)[.][A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u;
const portraitSourcePattern=/^(?:named-portrait\/[a-z0-9][a-z0-9_-]{0,47}|portrait\/(?:representative|idle|combat)\/portrait)$/u;
const sourcePattern=/^(?:cutout|variant)-[a-f0-9]{64}$/u,hex=/^[a-f0-9]{64}$/u;
const assert=(value,code='NPC_DESIGN_WORKFLOW_BINDING_INVALID')=>{if(!value)throw Error(code);};
const taskFor=id=>'workflow.task.'+sha(canonical([id,npcDirectDesignKey]));
const taskSpec={workerType:'image',taskType:npcDirectDesignOperation,taskKey:npcDirectDesignKey,predecessorKey:null,requestType:npcDirectDesignOperation};
const knownError=/^NPC_DESIGN_[A-Z0-9_]{1,80}$/u;

export function nextNpcDirectDesignFromPath(dbPath){
 return nextWorkflowTaskFromPath(dbPath,taskSpec);
}
export function validNpcDirectDesignInput(input){
 if(!['original','variant','portrait'].includes(input?.kind)||typeof input.intent!=='string'||!input.intent.isWellFormed()||
    input.intent!==input.intent.trim()||!input.intent||[...input.intent].length>2000||Buffer.byteLength(input.intent)>6000||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(input.intent))return false;
 if(input.kind==='original')return exact(input,['kind','intent']);
 return exact(input,['kind','intent','npcId','source'])&&typeof input.npcId==='string'&&npcPattern.test(input.npcId)&&
  exact(input.source,['id','sha256'])&&typeof input.source.id==='string'&&(sourcePattern.test(input.source.id)||input.kind==='portrait'&&portraitSourcePattern.test(input.source.id))&&
  typeof input.source.sha256==='string'&&hex.test(input.source.sha256);
}

export function selectNpcDirectMaster(snapshot){
 const doc=snapshot?.document,sections=doc?.sections,archived=doc?.hierarchy?.archivedCategoryIds;
 assert(doc?.projectId==='ProjectBS'&&Array.isArray(sections)&&Array.isArray(archived)&&!archived.includes('expression'),
  'NPC_DESIGN_MASTER_ART_UNAVAILABLE');
 const style=sections.filter(s=>s?.id==='expression');
 assert(style.length===1&&Array.isArray(style[0].fields),'NPC_DESIGN_MASTER_ART_UNAVAILABLE');
 const markdown=['visualStyle','visualProhibitions'].map((id,i)=>{
  const matching=style[0].fields.filter(f=>f?.id===id);
  assert(matching.length===1,'NPC_DESIGN_MASTER_ART_UNAVAILABLE');
  const value=matching[0].value,text=typeof value==='string'?value:JSON.stringify(value);
  assert(typeof text==='string'&&text.isWellFormed()&&text.trim()&&typeof value!=='number'&&typeof value!=='boolean'&&value!==null,
   'NPC_DESIGN_MASTER_ART_UNAVAILABLE');
  return '## '+(i?'Visual constraints':'Visual style')+'\n'+text;
 }).join('\n\n');
 assert(Buffer.byteLength(markdown)<=128*1024,'NPC_DESIGN_MASTER_ART_UNAVAILABLE');
 return markdown;
}

function claim(db,officialRequestId,taskId){
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare(`SELECT r.*,t.task_input,t.updated_at AS task_stamp
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE t.official_request_id=? AND t.task_id=? AND r.state='planned' AND r.reason IS NULL
   AND r.request_type=? AND r.project_id='binari' AND r.schema_version=? AND t.task_key=?
   AND t.task_type=? AND t.worker_type='image' AND t.depends_on_task_id IS NULL
   AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`)
   .get(officialRequestId,taskId,npcDirectDesignOperation,npcDirectDesignSchema,npcDirectDesignKey,npcDirectDesignOperation);
  if(!row){db.exec('COMMIT');return null;}
  const {schemaVersion,projectId,...input}=JSON.parse(row.payload);
  assert(schemaVersion===npcDirectDesignSchema&&projectId==='binari'&&validNpcDirectDesignInput(input)&&
   canonical({schemaVersion,projectId,...input})===row.payload&&sha(row.payload)===row.payload_sha256&&
   row.task_input===canonical(input)&&Number.isSafeInteger(row.task_stamp)&&row.task_stamp>=0&&row.task_stamp<Number.MAX_SAFE_INTEGER-1);
  assert(db.prepare('SELECT count(*) AS n FROM workflow_tasks WHERE official_request_id=?').get(officialRequestId).n===1);
  const claimStamp=Math.max(Date.now(),row.task_stamp+1),ownerTracked=hasPortraitReadOwner(db);
  assert(Number.isSafeInteger(row.registered_at)&&row.registered_at>=0&&row.registered_at<=claimStamp);
  assert(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${ownerTracked?',portrait_read_owner_pid=?':''}
    WHERE official_request_id=? AND task_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(claimStamp,...(ownerTracked?[process.pid]:[]),officialRequestId,taskId,row.task_stamp).changes===1);
  db.exec('COMMIT');
  return {row,input,ownerTracked,claim:Object.freeze({officialRequestId,taskId,claimStamp,projectId,payloadSha256:row.payload_sha256})};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
const currentWhere=`task_id=? AND official_request_id=? AND status='running' AND updated_at=? AND worker_type='image'
 AND task_key=? AND task_type=? AND task_input=? AND result_ref IS NULL AND depends_on_task_id IS NULL
 AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id
  AND r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.request_type=?
  AND r.schema_version=? AND r.payload=? AND r.payload_sha256=? AND r.registered_at=?)`;
const currentArgs=({row,claim})=>[claim.taskId,claim.officialRequestId,claim.claimStamp,npcDirectDesignKey,npcDirectDesignOperation,
 row.task_input,npcDirectDesignOperation,npcDirectDesignSchema,row.payload,row.payload_sha256,row.registered_at];
function verifyCurrent(db,selected){
 assert(db.prepare(`SELECT 1 FROM workflow_tasks WHERE ${currentWhere}`).get(...currentArgs(selected)),
  'NPC_DESIGN_WORKFLOW_CLAIM_CHANGED');
}
function exactCompleted(db,claim,resultRef){
 const existing=db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(claim.taskId,claim.officialRequestId);
 return existing?.status==='completed'&&existing.result_ref===resultRef;
}
function complete(db,selected,resultRef){
 const {claim}=selected;
 if(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
  WHERE ${currentWhere}`).run(resultRef,Math.max(Date.now(),claim.claimStamp+1),...currentArgs(selected)).changes===1)return;
 assert(exactCompleted(db,claim,resultRef),'NPC_DESIGN_WORKFLOW_COMPLETION_CHANGED');
}
function readBasis(input,bound,officialRequestId){
 const npcId=input.npcId??'npc.design-'+officialRequestId.slice(17);
 assert(exact(bound,['kind','intent','npcId','source'])&&bound.kind===input.kind&&bound.intent===input.intent&&bound.npcId===npcId,
  'NPC_DESIGN_WORKFLOW_READ_MISMATCH');
 if(!input.source){
  assert(bound.source===null,'NPC_DESIGN_WORKFLOW_READ_MISMATCH');
  return {npcId};
 }
 const {source}=bound;
 assert(exact(source,['id','sha256','base64'])&&source.id===input.source.id&&source.sha256===input.source.sha256&&
  typeof source.base64==='string'&&source.base64.length<=4*Math.ceil(npcDirectFrameLimit/3),'NPC_DESIGN_WORKFLOW_SOURCE_MISMATCH');
 const bytes=Buffer.from(source.base64,'base64');
 assert(bytes.toString('base64')===source.base64&&sha(bytes)===source.sha256,'NPC_DESIGN_WORKFLOW_SOURCE_MISMATCH');
 npcDirectPngShape(bytes);
 return {npcId,source:bytes};
}
const artifactImage=png=>({sha256:sha(png),base64:png.toString('base64')});
export async function runNpcDirectDesignFromPath({dbPath,officialRequestId,taskId,pds,renderNpcDirectDesign,signal}){
 assert(typeof officialRequestId==='string'&&idPattern.test(officialRequestId)&&taskId===taskFor(officialRequestId));
 assert(typeof renderNpcDirectDesign==='function'&&typeof pds?.readNpcDirectDesign==='function'&&
  typeof pds?.publishNpcDirectDesign==='function');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  if(signal?.aborted)return {state:'not_claimable',taskId};
  const selected=claim(db,officialRequestId,taskId);
  if(!selected)return {state:'not_claimable',taskId};
  let sent=false,ownerTracked=selected.ownerTracked;
  try{
   const {input,claim}=selected;
   const basis=readBasis(input,await pds.readNpcDirectDesign(claim,signal),officialRequestId);
   const masterMarkdown=selectNpcDirectMaster(await pds.readCinematicConcept(signal));
   signal?.throwIfAborted();verifyCurrent(db,selected);
   const rendered=await renderNpcDirectDesign({kind:input.kind,intent:input.intent,masterMarkdown,
    ...(basis.source?{source:basis.source}:{})},{signal});
   let artifact;
   if(input.kind==='original'){
    assert(exact(rendered,['original','baseline']),'NPC_DESIGN_WORKFLOW_RENDER_INVALID');
    const a=npcDirectPngShape(rendered.original),b=npcDirectPngShape(rendered.baseline);
    assert(rendered.baseline[25]===6&&a.width===b.width&&a.height===b.height&&!rendered.original.equals(rendered.baseline),
     'NPC_DESIGN_WORKFLOW_RENDER_INVALID');
    artifact={image:artifactImage(rendered.original),cutout:artifactImage(rendered.baseline)};
   }else{
    assert(exact(rendered,['image']),'NPC_DESIGN_WORKFLOW_RENDER_INVALID');npcDirectPngShape(rendered.image);
    assert(rendered.image[25]===6&&!basis.source.equals(rendered.image),'NPC_DESIGN_WORKFLOW_RENDER_INVALID');
    artifact={image:artifactImage(rendered.image)};
   }
   const npcRoot='binari/npcs/'+basis.npcId+'/',resultRef=input.kind==='portrait'?
    npcRoot+'assets/portraits/design-'+officialRequestId.slice(17,57)+'/image.png':npcRoot+'design/metadata.json';
   signal?.throwIfAborted();verifyCurrent(db,selected);
   if(ownerTracked){
    assert(await settleFailure(()=>finishPortraitRead(db,claim)),'NPC_DESIGN_WORKFLOW_CLAIM_CHANGED');
    ownerTracked=false;
   }
   signal?.throwIfAborted();
   sent=true;
   let receipt=null;
   try{receipt=await pds.publishNpcDirectDesign(claim,artifact);}catch{/* see exact persisted receipt rather than rerender */}
   if(!(exact(receipt,['ok','resultRef'])&&receipt.ok===true&&receipt.resultRef===resultRef)&&!exactCompleted(db,claim,resultRef)){
    let recovery=null;
    try{recovery=await pds.reconcileNpcDirectDesign?.(claim,signal);}catch{/* PDS may have completed just before the reconcile claim */}
    if(exact(recovery,['state'])&&recovery.state==='absent_fenced'){
     sent=false;throw Error('NPC_DESIGN_WORKFLOW_PUBLICATION_ABSENT_FENCED');
    }
    assert(exactCompleted(db,claim,resultRef)||exact(recovery,['state','resultRef'])&&recovery.state==='published'&&recovery.resultRef===resultRef,
     'NPC_DESIGN_WORKFLOW_PUBLICATION_UNCONFIRMED');
   }
   await retrySqliteBusy(()=>complete(db,selected,resultRef),taskId);
   return {state:'completed',taskId,resultRef};
  }catch(error){
   if(!sent){
    try{
     const changed=await settleFailure(()=>ownerTracked?finishPortraitRead(db,selected.claim,{failed:true,error}):
      markWorkflowTaskFailed(db,{...selected.claim,workerType:'image',error}));
     if(changed){
      const code=signal?.aborted?'NPC_DESIGN_WORKFLOW_CANCELLED':knownError.test(error?.message??'')?
       error.message:'NPC_DESIGN_WORKFLOW_FAILED_BEFORE_PUBLISH';
      return {state:'failed',taskId,code};
     }
    }catch{/* never report failure while the exact ledger transition remains unverified */}
   }
   return {state:'requires_reconciliation',taskId,code:'NPC_DESIGN_WORKFLOW_PUBLICATION_UNCONFIRMED'};
  }
 }finally{db.close();}
}
