import {selectPublishedNpcMasterArt} from './npc-master-art.mjs';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,
 markWorkflowTaskFailed} from './workflow-ready.mjs';
import {finishPortraitRead,hasPortraitReadOwner,portraitOwnerExited} from './portrait-read-owner.mjs';
import {imageGenerationTimeoutMs} from './generation-deadline.mjs';
import {settleFailure} from './failure-state.mjs';
import {npcDirectFrameLimit,npcDirectPropReferenceLimit,npcDirectPngAlpha,npcDirectPngShape} from './npc-direct-image.mjs';

export const npcDirectDesignOperation='npc.design.generate',npcDirectDesignKey='npc_design_generate';
export const npcDirectDesignSchema='ngs.npc-design-generate';
export const npcDesignAlphaOperation='npc.design.remove-background',npcDesignAlphaKey='npc_design_remove_background';
export const npcDesignPublishKinds=Object.freeze(['original','variant','portrait','representative']);
export const npcRawRef=id=>'ngs-private:npc-design/'+id+'/raw';
const idPattern=/^request[.]official[.][a-f0-9]{64}$/u,npcPattern=/^(?:npc|character)[.][A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u;
const portraitSourcePattern=/^(?:named-portrait\/[a-z0-9][a-z0-9_-]{0,47}|portrait\/(?:representative|idle|combat)\/portrait)$/u;
const sourcePattern=/^(?:cutout|variant)-[a-f0-9]{64}$/u,hex=/^[a-f0-9]{64}$/u;
const assert=(value,code='NPC_DESIGN_WORKFLOW_BINDING_INVALID')=>{if(!value)throw Error(code);};
const taskFor=(id,key=npcDirectDesignKey)=>'workflow.task.'+sha(canonical([id,key]));
const imageStage={lane:'image',type:npcDirectDesignOperation,key:npcDirectDesignKey};
const alphaStage={lane:'postprocess',type:npcDesignAlphaOperation,key:npcDesignAlphaKey};
const directPortrait=kind=>kind==='portrait'||kind==='representative';
const requiredAlphaError=kind=>kind==='original'?'NPC_DESIGN_ORIGINAL_REQUIRES_ALPHA':
 kind==='variant'?'NPC_DESIGN_VARIANT_REQUIRES_ALPHA':null;
const knownError=/^NPC_DESIGN_[A-Z0-9_]{1,80}$/u;
const exactGraphWhere=`r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.request_type=? AND r.schema_version=?
 AND t.worker_type=? AND t.task_type=? AND t.task_key=? AND t.result_ref IS NULL`;
const stageArgs=s=>[npcDirectDesignOperation,npcDirectDesignSchema,s.lane,s.type,s.key];
const rawPredecessor=(id)=>taskFor(id,npcDirectDesignKey);
function nextStage(dbPath,s){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE ${exactGraphWhere} AND ${workflowTaskEligibleSql(db,'t')}
    AND (SELECT COUNT(*) FROM workflow_tasks p WHERE p.official_request_id=t.official_request_id)=
      CASE WHEN json_extract(r.payload,'$.kind') IN ('portrait','representative') THEN ${s===imageStage?1:0} ELSE 2 END
    AND ${s===imageStage?'t.depends_on_task_id IS NULL':`EXISTS(SELECT 1 FROM workflow_tasks p
     WHERE p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id AND p.task_key='npc_design_generate'
      AND p.status='completed' AND p.result_ref='ngs-private:npc-design/'||t.official_request_id||'/raw')`}
    ORDER BY r.registered_at,t.task_id LIMIT 1`).get(...stageArgs(s))??null;
 }finally{db.close();}
}
export const nextNpcDirectDesignFromPath=dbPath=>nextStage(dbPath,imageStage);
export const nextNpcDesignAlphaFromPath=dbPath=>nextStage(dbPath,alphaStage);
const propReferenceFields=['propId','revision','sha256','imageSha256'];
const propIdPattern=/^[a-z0-9]+(?:[-._][a-z0-9]+)*$/u;
const validPropReference=pin=>exact(pin,propReferenceFields)&&typeof pin.propId==='string'&&
 pin.propId.length>=2&&pin.propId.length<=80&&propIdPattern.test(pin.propId)&&
 Number.isSafeInteger(pin.revision)&&pin.revision>=1&&
 [pin.sha256,pin.imageSha256].every(h=>typeof h==='string'&&hex.test(h));

export function validNpcDirectDesignInput(input){
 if(!npcDesignPublishKinds.includes(input?.kind)||typeof input.intent!=='string'||!input.intent.isWellFormed()||
    input.intent!==input.intent.trim()||!input.intent||[...input.intent].length>2000||Buffer.byteLength(input.intent)>6000||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(input.intent))return false;
 if(input.kind==='original')return exact(input,['kind','intent']);
 const withProp=Object.hasOwn(input,'propReference'),withName=Object.hasOwn(input,'name');
 if(withName&&(input.kind!=='portrait'||typeof input.name!=='string'||!input.name.isWellFormed()||
    input.name.trim()!==input.name||!input.name||[...input.name].length>100||/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(input.name)))return false;
 return exact(input,['kind','intent','npcId','source',...(withProp?['propReference']:[]),...(withName?['name']:[])])&&
  (!withProp||input.kind==='variant'&&validPropReference(input.propReference))&&typeof input.npcId==='string'&&npcPattern.test(input.npcId)&&
  exact(input.source,['id','sha256'])&&typeof input.source.id==='string'&&(input.kind==='representative'?/^named-portrait\/design-[a-f0-9]{40}$/.test(input.source.id):sourcePattern.test(input.source.id)||input.kind==='portrait'&&portraitSourcePattern.test(input.source.id))&&
  typeof input.source.sha256==='string'&&hex.test(input.source.sha256);
}

export const selectNpcDirectMaster=selectPublishedNpcMasterArt;

function verifyNodes(db,id,canonicalInput,stage){
 const tasks=db.prepare('SELECT * FROM workflow_tasks WHERE official_request_id=?').all(id);
 const rawId=rawPredecessor(id),alphaId=taskFor(id,npcDesignAlphaKey);
 const same=(row,s,taskId,depends)=>row?.task_id===taskId&&row.task_key===s.key&&row.task_type===s.type&&row.worker_type===s.lane&&
  row.depends_on_task_id===depends&&row.task_input===canonicalInput&&[2,3,4,5].every(i=>row['depends_on_task_id_'+i]==null);
 const raw=tasks.find(x=>x.task_id===rawId),alpha=tasks.find(x=>x.task_id===alphaId);
 assert(same(raw,imageStage,rawId,null));
 if(directPortrait(JSON.parse(canonicalInput).kind)){
  assert(stage===imageStage&&tasks.length===1);
  return;
 }
 assert(tasks.length===2&&same(alpha,alphaStage,alphaId,rawId));
 if(stage===alphaStage)assert(raw.status==='completed'&&raw.result_ref===npcRawRef(id),'NPC_DESIGN_ALPHA_PREDECESSOR_CHANGED');
 else assert(alpha.status==='pending'&&alpha.result_ref===null,'NPC_DESIGN_WORKFLOW_DEPENDENT_CHANGED');
}
function claim(db,officialRequestId,taskId,s){
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare(`SELECT r.*,t.task_input,t.updated_at AS task_stamp
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE t.official_request_id=? AND t.task_id=? AND ${exactGraphWhere} AND ${workflowTaskEligibleSql(db,'t')}`)
   .get(officialRequestId,taskId,...stageArgs(s));
  if(!row){db.exec('COMMIT');return null;}
  const {schemaVersion,projectId,...input}=JSON.parse(row.payload);
  assert(schemaVersion===npcDirectDesignSchema&&projectId==='binari'&&validNpcDirectDesignInput(input)&&
   canonical({schemaVersion,projectId,...input})===row.payload&&sha(row.payload)===row.payload_sha256&&
   row.task_input===canonical(input)&&Number.isSafeInteger(row.task_stamp)&&row.task_stamp>=0&&row.task_stamp<Number.MAX_SAFE_INTEGER-1);
  verifyNodes(db,officialRequestId,row.task_input,s);
  const claimStamp=Math.max(Date.now(),row.task_stamp+1),ownerTracked=hasPortraitReadOwner(db);
  assert(Number.isSafeInteger(row.registered_at)&&row.registered_at>=0&&row.registered_at<=claimStamp);
  assert(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${ownerTracked?',portrait_read_owner_pid=?':''}
    WHERE official_request_id=? AND task_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(claimStamp,...(ownerTracked?[process.pid]:[]),officialRequestId,taskId,row.task_stamp).changes===1);
  db.exec('COMMIT');
  return {row,input,stage:s,ownerTracked,claim:Object.freeze({officialRequestId,taskId,claimStamp,projectId,payloadSha256:row.payload_sha256})};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
const currentWhere=`task_id=? AND official_request_id=? AND status='running' AND updated_at=? AND worker_type=?
 AND task_key=? AND task_type=? AND task_input=? AND result_ref IS NULL
 AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id
  AND r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.request_type=?
  AND r.schema_version=? AND r.payload=? AND r.payload_sha256=? AND r.registered_at=?)`;
const currentArgs=({row,claim,stage:s})=>[claim.taskId,claim.officialRequestId,claim.claimStamp,s.lane,s.key,s.type,
 row.task_input,npcDirectDesignOperation,npcDirectDesignSchema,row.payload,row.payload_sha256,row.registered_at];
function verifyCurrent(db,selected){
 assert(db.prepare(`SELECT 1 FROM workflow_tasks WHERE ${currentWhere}`).get(...currentArgs(selected)),
  'NPC_DESIGN_WORKFLOW_CLAIM_CHANGED');
 verifyNodes(db,selected.claim.officialRequestId,selected.row.task_input,selected.stage);
}
function exactCompleted(db,claim,resultRef){
 const existing=db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(claim.taskId,claim.officialRequestId);
 return existing?.status==='completed'&&existing.result_ref===resultRef;
}
function complete(db,selected,resultRef){
 const {claim}=selected,tracked=hasPortraitReadOwner(db);
 if(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}${tracked?',portrait_read_owner_pid=NULL':''}
  WHERE ${currentWhere}`).run(resultRef,Math.max(Date.now(),claim.claimStamp+1),...currentArgs(selected)).changes===1)return;
 assert(exactCompleted(db,claim,resultRef),'NPC_DESIGN_WORKFLOW_COMPLETION_CHANGED');
 if(tracked)db.prepare(`UPDATE workflow_tasks SET portrait_read_owner_pid=NULL WHERE task_id=? AND official_request_id=?
  AND status='completed' AND result_ref=? AND portrait_read_owner_pid=?`).run(claim.taskId,claim.officialRequestId,resultRef,process.pid);
}

// An ownerless row can come from a pre-upgrade worker that dropped its owner
// immediately before publication. Allow the full render and transport window
// before fencing it. A recorded owner is never touched while that PID lives.
const ownerlessRecoveryAgeMs=imageGenerationTimeoutMs+180_000;
export async function recoverNpcDesignPublications({dbPath,pds,signal,only=null,now=Date.now,ownerExited=portraitOwnerExited}){
 assert(typeof pds?.reconcileNpcDirectDesign==='function');
 assert(only===null||Array.isArray(only)&&only.length>0&&only.length<=8&&only.every(x=>idPattern.test(x)));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{timeout:1500});
 const outcomes=[];
 try{
  protectSchema(db);
  if(!hasPortraitReadOwner(db))return outcomes;
  const rows=db.prepare(`SELECT r.*,t.task_id,t.task_input,t.updated_at AS task_stamp,t.portrait_read_owner_pid AS owner
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE ${exactGraphWhere} AND json_valid(r.payload) AND t.status='running' AND
    (t.portrait_read_owner_pid IS NOT NULL OR t.updated_at<=?)
    ${only?'AND t.official_request_id IN ('+only.map(()=>'?').join(',')+')':''}
   ORDER BY t.updated_at,t.task_id`).all(...stageArgs(imageStage),now()-ownerlessRecoveryAgeMs,...(only??[]));
  let attempted=0;
  for(const row of rows){
   if(signal?.aborted||attempted>=8)break;
   if(row.owner!==null&&!ownerExited(row.owner))continue;
   const oid=row.official_request_id,taskId=row.task_id,claimStamp=row.task_stamp;
   if(!idPattern.test(oid)||taskId!==taskFor(oid)||!Number.isSafeInteger(claimStamp)||claimStamp<1)continue;
   const {schemaVersion,projectId,...input}=JSON.parse(row.payload);
   if(schemaVersion!==npcDirectDesignSchema||projectId!=='binari'||!validNpcDirectDesignInput(input)||
      canonical(input)!==row.task_input||sha(row.payload)!==row.payload_sha256)continue;
   const claim={officialRequestId:oid,taskId,claimStamp,projectId,payloadSha256:row.payload_sha256};
   const selected={row,claim,stage:imageStage};
   try{verifyCurrent(db,selected);}catch{continue;}
   const ref=directPortrait(input.kind)?finalRef(input,oid):npcRawRef(oid);
   attempted++;
   try{
    const proof=await pds.reconcileNpcDirectDesign(claim,signal);
    if(published(proof,ref)){
     await retrySqliteBusy(()=>complete(db,selected,ref),taskId);
     outcomes.push({state:'completed',taskId,resultRef:ref});
    }else if(exact(proof,['state'])&&proof.state==='absent_fenced'){
     const changed=await settleFailure(()=>db.prepare(`UPDATE workflow_tasks SET status='failed',updated_at=?,
      portrait_read_owner_pid=NULL${saveReservationClearSql(db)} WHERE ${currentWhere} AND portrait_read_owner_pid IS ?`)
      .run(Math.max(now(),claimStamp+1),...currentArgs(selected),row.owner).changes===1);
     if(changed)outcomes.push({state:'failed',taskId,code:'NPC_DESIGN_WORKFLOW_PUBLICATION_ABSENT_FENCED'});
    }
   }catch{/* Busy or unavailable storage is not evidence of failure. Revisit next sweep. */}
  }
  return outcomes;
 }finally{db.close();}
}
function readBasis(input,bound,officialRequestId){
 const npcId=input.npcId??'npc.design-'+officialRequestId.slice(17);
 const withProp=Object.hasOwn(input,'propReference'),withName=Object.hasOwn(input,'name');
 assert(exact(bound,['kind','intent','npcId','source',...(withProp?['propReference']:[]),...(withName?['name']:[])])&&
  bound.kind===input.kind&&bound.intent===input.intent&&bound.npcId===npcId&&(!withName||bound.name===input.name),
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
 if(!withProp)return {npcId,source:bytes};
 const reference=bound.propReference,code='NPC_DESIGN_WORKFLOW_PROP_REFERENCE_MISMATCH';
 assert(exact(reference,[...propReferenceFields,'base64'])&&propReferenceFields.every(k=>reference[k]===input.propReference[k])&&
  typeof reference.base64==='string'&&reference.base64.length<=4*Math.ceil(npcDirectPropReferenceLimit/3),code);
 const prop=Buffer.from(reference.base64,'base64');
 assert(prop.toString('base64')===reference.base64&&sha(prop)===reference.imageSha256,code);
 try{npcDirectPngShape(prop,npcDirectPropReferenceLimit);}catch{throw Error(code);}
 return {npcId,source:bytes,propReference:prop};
}
const artifactImage=png=>({image:{sha256:sha(png),base64:png.toString('base64')}});
const published=(receipt,resultRef)=>exact(receipt,['state','resultRef'])&&receipt.state==='published'&&receipt.resultRef===resultRef;
function readRaw(dto){
 assert(exact(dto,['sha256','base64'])&&typeof dto.sha256==='string'&&hex.test(dto.sha256)&&typeof dto.base64==='string'&&
  dto.base64.length<=4*Math.ceil(npcDirectFrameLimit/3),'NPC_DESIGN_ALPHA_SOURCE_MISMATCH');
 const raw=Buffer.from(dto.base64,'base64');
 assert(raw.toString('base64')===dto.base64&&sha(raw)===dto.sha256,'NPC_DESIGN_ALPHA_SOURCE_MISMATCH');
 return raw;
}
function finalRef(input,officialRequestId){
 const npcId=input.npcId??'npc.design-'+officialRequestId.slice(17),npcRoot='binari/npcs/'+npcId+'/';
 return input.kind==='portrait'?npcRoot+'assets/portraits/design-'+officialRequestId.slice(17,57)+'/image.png':input.kind==='representative'?npcRoot+'assets/portraits/representative/portrait.png':npcRoot+'design/metadata.json';
}
async function execute({dbPath,officialRequestId,taskId,pds,signal},stage,work){
 assert(typeof officialRequestId==='string'&&idPattern.test(officialRequestId)&&taskId===taskFor(officialRequestId,stage.key));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  if(signal?.aborted)return {state:'not_claimable',taskId};
  const selected=claim(db,officialRequestId,taskId,stage);
  if(!selected)return {state:'not_claimable',taskId};
  let sent=false,ownerTracked=selected.ownerTracked;
  try{
   const {input,claim}=selected;
   const resultRef=stage===imageStage&&!directPortrait(input.kind)?npcRawRef(officialRequestId):finalRef(input,officialRequestId);
   const reverify=()=>{signal?.throwIfAborted();verifyCurrent(db,selected);};
   const artifact=await work.render(input,claim,reverify,resultRef);
   reverify();
   if(ownerTracked&&stage!==imageStage){
    assert(await settleFailure(()=>finishPortraitRead(db,claim,{workerType:stage.lane})),'NPC_DESIGN_WORKFLOW_CLAIM_CHANGED');
    ownerTracked=false;
   }
   signal?.throwIfAborted();
   if(artifact){
    sent=true;
    let receipt=null;
    try{receipt=await work.publish(claim,artifact);}catch{/* use exact persisted receipt rather than rerender */}
    if(!(exact(receipt,['ok','resultRef'])&&receipt.ok===true&&receipt.resultRef===resultRef)&&!exactCompleted(db,claim,resultRef)){
     let recovery=null;
     try{recovery=await work.reconcile(claim,signal);}catch{/* PDS may complete just before reconciliation */}
     if(exact(recovery,['state'])&&recovery.state==='absent_fenced'){
      sent=false;throw Error('NPC_DESIGN_WORKFLOW_PUBLICATION_ABSENT_FENCED');
     }
     assert(exactCompleted(db,claim,resultRef)||published(recovery,resultRef),'NPC_DESIGN_WORKFLOW_PUBLICATION_UNCONFIRMED');
    }
   }
   await retrySqliteBusy(()=>complete(db,selected,resultRef),taskId);
   return {state:'completed',taskId,resultRef};
  }catch(error){
   if(!sent){
    try{
     const changed=await settleFailure(()=>ownerTracked?finishPortraitRead(db,selected.claim,{failed:true,error,workerType:stage.lane}):
      markWorkflowTaskFailed(db,{...selected.claim,workerType:stage.lane,error}));
     if(changed){
      const code=signal?.aborted?'NPC_DESIGN_WORKFLOW_CANCELLED':knownError.test(error?.message??'')?
       error.message:'NPC_DESIGN_WORKFLOW_FAILED_BEFORE_PUBLISH';
      return {state:'failed',taskId,code};
     }
    }catch{/* never report failure while the exact ledger transition remains unverified */}
   }
   // Publication was attempted, but the storage authority could not confirm
   // it yet. Release this owner so an idle worker can reconcile without rendering.
   if(ownerTracked)try{await settleFailure(()=>finishPortraitRead(db,selected.claim,{workerType:stage.lane}));}catch{}
   return {state:'requires_reconciliation',taskId,code:'NPC_DESIGN_WORKFLOW_PUBLICATION_UNCONFIRMED'};
  }
 }finally{db.close();}
}

export function runNpcDirectDesignFromPath(options){
 const {pds,officialRequestId,renderNpcDirectDesign,signal}=options;
 assert(typeof renderNpcDirectDesign==='function'&&
  ['readNpcDirectDesign','resultNpcDirectDesign','publishNpcDirectDesign','reconcileNpcDirectDesign','readCinematicConcept']
   .every(k=>typeof pds?.[k]==='function'));
 return execute(options,imageStage,{
  async render(input,claim,reverify,resultRef){
   // Check private immutable receipt before every provider call. A retry after
   // any prior saved raw must complete the ledger, not recreate the image.
   const prior=await pds.resultNpcDirectDesign(claim,signal);
   if(published(prior,resultRef))return null;
   assert(exact(prior,['state'])&&prior.state==='absent','NPC_DESIGN_RAW_RECEIPT_INVALID');
   const basis=readBasis(input,await pds.readNpcDirectDesign(claim,signal),officialRequestId);
   if(input.kind==='representative'){
    reverify();return artifactImage(basis.source);
   }
   const masterMarkdown=selectNpcDirectMaster(await pds.readCinematicConcept(signal,'npc'));
   reverify();
   const rendered=await renderNpcDirectDesign({kind:input.kind,intent:input.intent,masterMarkdown,
    ...(basis.source?{source:basis.source}:{}),
    ...(basis.propReference?{propReference:basis.propReference}:{})},{signal});
   npcDirectPngShape(rendered);
   assert(!basis.source?.equals(rendered)&&!basis.propReference?.equals(rendered),'NPC_DESIGN_WORKFLOW_RENDER_INVALID');
   const required=requiredAlphaError(input.kind);
   if(required)assert(npcDirectPngAlpha(rendered)==='transparent',required);
   else assert(npcDirectPngAlpha(rendered)!=='empty','NPC_DESIGN_ALPHA_EMPTY');
   return artifactImage(rendered);
  },
  publish:(claim,artifact)=>pds.publishNpcDirectDesign(claim,artifact),
  reconcile:(claim,signal)=>pds.reconcileNpcDirectDesign(claim,signal),
 });
}

export function runNpcDesignAlphaFromPath(options){
 const {pds,frameOriginal,signal}=options;
 assert(['read','publish','reconcile'].every(k=>typeof pds?.[k]==='function'));
 return execute(options,alphaStage,{
  async render(input,claim,reverify){
   const original=readRaw(await pds.read(claim,signal));
   const {width,height}=npcDirectPngShape(original);
   reverify();
   const alpha=npcDirectPngAlpha(original);
   assert(alpha!=='empty','NPC_DESIGN_ALPHA_EMPTY');
   const required=requiredAlphaError(input.kind);
   assert(required&&alpha==='transparent',required??'NPC_DESIGN_WORKFLOW_BINDING_INVALID');
   let rendered=original;
   if(input.kind==='original'){
    assert(typeof frameOriginal==='function','NPC_DESIGN_FRAME_CONFIG');
    rendered=await frameOriginal(original,{signal});
   }
   const size=npcDirectPngShape(rendered);
   assert((input.kind==='original'||size.width===width&&size.height===height)&&rendered[25]===6&&
    npcDirectPngAlpha(rendered)==='transparent'&&sha(rendered)!==input.source?.sha256,'NPC_DESIGN_CUTOUT_GEOMETRY');
   return artifactImage(rendered);
  },
  publish:(claim,artifact)=>pds.publish(claim,artifact),
  reconcile:(claim,signal)=>pds.reconcile(claim,signal),
 });
}
