import {retrySqliteBusy,isSqliteBusyExhausted} from './sqlite-busy-retry.mjs';
import {failUnreservedSave} from './sqlite-busy-retry.mjs';
import {formatConceptSections} from './concept-sections.mjs';
/** One exact document task. Storage and rendering are supplied by trusted ports. */
import {DatabaseSync} from 'node:sqlite';
import {settleFailure} from './failure-state.mjs';
import {assertDatabasePath,markWorkflowTaskFailed,protectSchema,documentTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {exact} from './vendor/planner-89c7568/planner.mjs';
import {buildPlan as buildConceptPlan} from './vendor/planner-concept-v1/planner.mjs';
import {canonical,sha} from './vendor/planner-89c7568/envelope.mjs';

const validId=(v)=>typeof v==='string'&&/^workflow\.task\.[a-f0-9]{64}$/.test(v);
const CONCEPT='concept.category-generate';
const spec={key:'category_generate',artifact:'workflow.concept-category-markdown.v1'};
const planningFailureCodes=new Set([
 'NPC_PLANNING_PDS_READ_TIMEOUT','DOCUMENT_WORKER_LOCAL_TRANSPORT','DOCUMENT_PDS_CONNECT_REFUSED_BEFORE_SEND',
 'WORKFLOW_PLAN_CHARACTER_CHANGED','WORKFLOW_PLAN_BASIS_INVALID','WORKFLOW_PLAN_PRESET_METADATA_INVALID','WORKFLOW_PLAN_UPSTREAM_INVALID',
 'PLANNING_FOLDER_MCP_UNAVAILABLE','PLANNING_FOLDER_RESPONSE_INVALID','PLANNING_FOLDER_MEDIA_NOT_ALLOWED',
 'PLANNING_FOLDER_LOCAL_PATH_INVALID','PLANNING_FOLDER_DIGEST_MISMATCH','PLANNING_FOLDER_SNAPSHOT_CHANGED',
 'WORKFLOW_PLAN_SOURCE_SHAPE','WORKFLOW_PLAN_SOURCE_BINDING','WORKFLOW_PLAN_SOURCE_ORDER','WORKFLOW_PLAN_SOURCE_SCOPE_EMPTY',
 'WORKFLOW_PLAN_MANIFEST_CHANGED','WORKFLOW_PLAN_SNAPSHOT_REQUIRED','WORKFLOW_PLAN_SNAPSHOT_UNTRUSTED',
 'WORKFLOW_PLAN_SNAPSHOT_FILE_INVALID','WORKFLOW_PLAN_SNAPSHOT_FILE_UNTRUSTED','WORKFLOW_PLAN_SOURCE_JSON_INVALID',
 'WORKFLOW_PLAN_CONCEPT_REQUIRED','WORKFLOW_PLAN_CONCEPT_SECTION','WORKFLOW_PLAN_CONCEPT_SUMMARY','WORKFLOW_PLAN_PROMPT_TOO_LARGE','REPRESENTATIVE_INPUT_INVALID',
 'REPRESENTATIVE_CODEX_UNAVAILABLE','REPRESENTATIVE_CODEX_START_FAILED','REPRESENTATIVE_CODEX_TIMEOUT',
 'REPRESENTATIVE_CODEX_FAILED','REPRESENTATIVE_CODEX_OUTPUT_INVALID','REPRESENTATIVE_CODEX_STDIO_FAILED',
 'WORKFLOW_DOCUMENT_PUBLICATION_REJECTED','WORKFLOW_PLAN_MARKDOWN_INVALID','WORKFLOW_PLAN_CONTENT_INVALID','WORKFLOW_PLAN_COMBAT_WEAPON_REQUIRED',
]);
const pdsTransportKinds=new Set(['deadline_exceeded','caller_aborted','http_error','invalid_content_type',
 'response_too_large','response_aborted','response_stream_error','unexpected_conflict_response',
 'invalid_json','connection_refused','connection_reset','request_error','connection_error']);
const completionFailureReason=error=>{
 if(error?.message==='WORKFLOW_PRESET_COMPLETION_CHANGED')return 'WORKFLOW_DOCUMENT_COMPLETION_CLAIM_CHANGED';
 const sqlite=Number.isInteger(error?.errcode)?error.errcode&255:null;
 if(sqlite===5)return 'SQLITE_BUSY';
 if(sqlite===6)return 'SQLITE_LOCKED';
 if(sqlite===19)return 'SQLITE_CONSTRAINT';
 return sqlite!==null?'WORKFLOW_DOCUMENT_COMPLETION_SQLITE_ERROR':'WORKFLOW_DOCUMENT_COMPLETION_RECORD_FAILED';
};
const planningFailureFields=(stage,error)=>stage?{
 failureStage:stage,reasonCode:stage==='record-completion'?completionFailureReason(error):
  planningFailureCodes.has(error?.message)?error.message:'NPC_PLANNING_STAGE_FAILED',
 ...(stage==='publish-request'&&pdsTransportKinds.has(error?.pdsTransportKind)?{
  pdsTransportKind:error.pdsTransportKind,
  ...(Number.isInteger(error.pdsHttpStatus)&&error.pdsHttpStatus>=100&&error.pdsHttpStatus<=599?
   {pdsHttpStatus:error.pdsHttpStatus}:{}),
 }:{}),
}:{};
const ready=db=>`SELECT t.task_id,t.task_key,t.task_input,t.depends_on_task_id,
  t.updated_at AS task_updated_at,
  (SELECT p.result_ref FROM workflow_tasks p
   WHERE p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id) AS parent_result_ref,
  r.*
 FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
 WHERE t.task_id=? AND r.official_request_id=? AND ${documentTaskEligibleSql(db)} AND t.task_type=?
 AND t.worker_type='document' AND t.result_ref IS NULL AND r.state='planned'
 AND (t.depends_on_task_id IS NULL OR EXISTS (
   SELECT 1 FROM workflow_tasks p
   WHERE p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id AND p.status='completed'
 ))`;

function claim(db,taskId,officialRequestId,operation){
 db.exec('BEGIN IMMEDIATE');
 try{
  const readySql=ready(db);
  const row=db.prepare(readySql).get(taskId,officialRequestId,operation);
  if(!row){db.exec('COMMIT');return null;}
  const plan=buildConceptPlan({officialRequestId:row.official_request_id,projectId:row.project_id,requestType:row.request_type,
   schemaVersion:row.schema_version,payload:JSON.parse(row.payload),payloadSha256:row.payload_sha256,
   status:'registered',registeredAt:row.registered_at});
  const expected=plan.tasks.find(t=>t.key===spec.key||t.key==='markdown_revise');
  if(!expected||expected.id!==taskId||row.task_key!==expected.key||row.payload!==plan.payload||
      row.task_input!==canonical(expected.input)||row.depends_on_task_id!==expected.dependsOn||
      !Number.isSafeInteger(row.task_updated_at)||row.task_updated_at<0)throw Error('WORKFLOW_PRESET_BINDING_INVALID');
  const stamp=Math.max(Date.now(),row.task_updated_at+1);
  if(!Number.isSafeInteger(stamp))throw Error('WORKFLOW_PRESET_CLAIM_CLOCK');
  const changed=db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
    WHERE task_id=(SELECT task_id FROM (${readySql})) AND updated_at=?`).run(stamp,taskId,officialRequestId,operation,row.task_updated_at).changes;
  if(changed!==1)throw Error('WORKFLOW_PRESET_CLAIM_CHANGED');
  const payload=plan.planningAddPayload??JSON.parse(plan.payload);
  const command=Object.freeze({officialRequestId:row.official_request_id,taskId,projectId:row.project_id,
   categoryId:expected.input.categoryId,
   payloadSha256:row.payload_sha256,operation,
   predecessorReceiptRef:row.parent_result_ref??null});
  db.exec('COMMIT');
  return {row,stamp,command,payload};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function finish(db,selected,resultRef){
 const {row,stamp,command}=selected;
 db.exec('BEGIN IMMEDIATE');
 try{
  const clearSaving=db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='save_started_at')?',save_started_at=NULL':'';
  const changed=db.prepare(`UPDATE workflow_tasks SET status='completed',updated_at=?,result_ref=?${clearSaving}
     WHERE task_id=? AND official_request_id=? AND status='running' AND worker_type='document'
       AND task_type=? AND task_key=? AND task_input=? AND updated_at=?
       AND result_ref IS NULL AND depends_on_task_id IS ?
       AND EXISTS (SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id
         AND r.state='planned' AND r.project_id=? AND r.request_type=? AND r.schema_version=?
         AND r.payload=? AND r.payload_sha256=? AND r.registered_at=?)`)
   .run(Math.max(Date.now(),stamp+1),resultRef,command.taskId,command.officialRequestId,
       command.operation,row.task_key,row.task_input,stamp,row.depends_on_task_id,row.project_id,row.request_type,
       row.schema_version,row.payload,row.payload_sha256,row.registered_at).changes;
  if(changed!==1)throw Error('WORKFLOW_PRESET_COMPLETION_CHANGED');
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}

const goodMarkdown=(value,title)=>typeof value==='string'&&value.isWellFormed()&&value.trim().length>0&&
 Buffer.byteLength(value)<=1024*1024&&!/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/u.test(value)&&
 value.replaceAll('\r\n','\n').split('\n',1)[0]==='# '+title;
function checkAuthoredMarkdown(content,title){
 if(!goodMarkdown(content,title)||content.length>12000||!content.replaceAll('\r\n','\n').split('\n')
  .slice(1).some(line=>/^## [^#\s]/u.test(line)))throw Error('WORKFLOW_CONCEPT_MARKDOWN_INVALID');
 return content;
}
function exactMigrationMarkdown(content,categoryId,title){
 if(typeof content!=='string'||!content.isWellFormed()||!content.trim()||
  Buffer.byteLength(content)>1024*1024||content.includes('\0'))return false;
 const [marker,heading]=content.split('\n',2),prefix='<!-- ngs/category:',suffix=' -->';
 if(!marker.startsWith(prefix+'{')||!marker.endsWith('}'+suffix)||heading!=='# '+title)return false;
 try{
  const metadata=JSON.parse(marker.slice(prefix.length,-suffix.length));
  return metadata!==null&&metadata.id===categoryId&&metadata.title===title&&Array.isArray(metadata.fieldIds);
 }catch{return false;}
}
function validUpdateMarkdown(content,categoryId,title){
 if(exactMigrationMarkdown(content,categoryId,title))return true;
 return goodMarkdown(content,title)&&content.replaceAll('\r\n','\n').split('\n')
  .slice(1).some(line=>/^## [^#\s]/u.test(line));
}
function flatPromptMarkdown(source){
 let fence=null;
 return source.split(/(?<=\n)/u).filter(line=>{
  const m=/^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/u.exec(line);
  if(m){
   const mark=m[1];
   if(!fence)fence=mark;
   else if(mark[0]===fence[0]&&mark.length>=fence.length&&!m[2].trim())fence=null;
   return true;
  }
  if(fence)return true;
  const marker=/^<!-- ngs\/(category|field):(\{[^\r\n]+\}) -->(?:\r?\n)?$/u.exec(line);
  if(!marker)return true;
  try{
   const data=JSON.parse(marker[2]);
   return !(data&&typeof data.id==='string'&&
    (marker[1]==='category'?typeof data.title==='string'&&Array.isArray(data.fieldIds):typeof data.label==='string'));
  }catch{return true;}
 }).join('');
}
async function generateConceptCategory(selected,pds,render,signal){
 const {payload,command,stamp}=selected;
 if(payload.operation==='migrate'){
  const value=await pds.readConceptCategory(command,stamp,signal);
  if(!exact(value,['categoryId','title','source'])||value.categoryId!==command.categoryId||value.title!==payload.title||
   !exactMigrationMarkdown(value.source,command.categoryId,payload.title))throw Error('WORKFLOW_CONCEPT_MIGRATION_SOURCE_INVALID');
  return {content:value.source};
 }
 if(payload.operation==='update'){
  if(typeof render!=='function')throw Error('WORKFLOW_CONCEPT_RENDER_REQUIRED');
  const {categoryId,title,requirements}=payload;
  const flat=/^request[.]official[.][a-f0-9]{64}$/.test(categoryId);
  const value=await pds.readConceptCategory(command,stamp,signal);
  if(!exact(value,['categoryId','title','source','sourceSha256',...(flat?['sourceRevision']:[])])||value.categoryId!==categoryId||value.title!==title||
   typeof value.source!=='string'||!value.source.isWellFormed()||!value.source.trim()||Buffer.byteLength(value.source)>1024*1024||
   !(flat?Number.isSafeInteger(value.sourceRevision)&&value.sourceRevision>0:validUpdateMarkdown(value.source,categoryId,title))||
   typeof value.sourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sourceSha256)||
   sha(value.source)!==value.sourceSha256)throw Error('WORKFLOW_CONCEPT_UPDATE_SOURCE_INVALID');
  const content=await render({categoryId,title,requirements,source:flat?flatPromptMarkdown(value.source):value.source},{signal});
  if(flat){
   checkAuthoredMarkdown(content,title);
   if(flatPromptMarkdown(content)!==content)throw Error('WORKFLOW_CONCEPT_MARKDOWN_INVALID');
   return {content,expectedSourceSha256:value.sourceSha256,expectedSourceRevision:value.sourceRevision};
  }
  if(!validUpdateMarkdown(content,categoryId,title)||
   (!content.startsWith('<!-- ngs/category:')&&content.length>12000)||
   content.startsWith('<!-- ngs/category:')!==value.source.startsWith('<!-- ngs/category:'))
   throw Error('WORKFLOW_CONCEPT_MARKDOWN_INVALID');
  return {content,expectedSourceSha256:value.sourceSha256};
 }
 if(!['add','replace'].includes(payload.operation)||typeof render!=='function')throw Error('WORKFLOW_CONCEPT_RENDER_REQUIRED');
 const {categoryId,title,outline,requirements}=payload;
 const sections=payload.requiredSections;
 const generated=await render({categoryId,title,outline,requirements,
  ...(sections===undefined?{}:{requiredSections:[...sections]})},{signal});
 return {content:sections===undefined?checkAuthoredMarkdown(generated,title):formatConceptSections(title,sections,generated)};
}
export async function runSelectedDocument({db,taskId,officialRequestId,pds,operation=CONCEPT,render,signal}){
 if(operation!==CONCEPT)throw Error('WORKFLOW_DOCUMENT_OPERATION_DENIED');
 if(typeof officialRequestId!=='string'||!/^request\.official\.[a-f0-9]{64}$/.test(officialRequestId))throw Error('WORKFLOW_PRESET_OFFICIAL_ID_INVALID');
 if(!validId(taskId))throw Error('WORKFLOW_PRESET_TASK_ID_INVALID');
 if(typeof pds?.readConceptCategory!=='function'||typeof pds?.publishConceptCategory!=='function')
  throw Error('WORKFLOW_DOCUMENT_PORT_REQUIRED');
 signal?.throwIfAborted();
 protectSchema(db);
 const selected=claim(db,taskId,officialRequestId,operation);
 if(!selected)return {state:'not_claimable',taskId};
 let publicationStarted=false,planningFailureStage;
 const unresolved={state:'requires_reconciliation',taskId,code:'WORKFLOW_PLAN_RECONCILIATION_REQUIRED'};
 try{
  const artifact=canonical({schemaVersion:spec.artifact,categoryId:selected.command.categoryId,
   title:selected.payload.title,...await generateConceptCategory(selected,pds,render,signal)});
  signal?.throwIfAborted();
  const staged=selected.payload.operation==='update',command=Object.freeze({...selected.command,artifact});
  publicationStarted=true;planningFailureStage='publish-request';
  const response=await pds.publishConceptCategory(command,selected.stamp,signal);
  const resultRef=staged?response?.resultRef:null;
  if(!(staged?exact(response,['ok','resultRef'])&&typeof resultRef==='string'&&/^markdown[.]transient[.][a-f0-9]{64}$/.test(resultRef):exact(response,['ok']))||response.ok!==true)return {...unresolved,failureStage:'verify-publish-ack'};
  planningFailureStage='record-completion';
  await retrySqliteBusy(()=>finish(db,selected,resultRef),taskId);
  return {state:'completed',taskId,resultRef,...(operation===CONCEPT&&selected.payload.operation==='migrate'?
   {conversion:'deterministic-markdown'}:{})};
 }catch(error){
  // Fail closed on an ambiguous save result. Definite no-send/rejection and
  // post-ack completion recording errors follow the ordinary retry path.
  const notSent=error?.message==='DOCUMENT_PDS_CONNECT_REFUSED_BEFORE_SEND';
  const planRejected=planningFailureStage==='publish-request'&&error?.message==='WORKFLOW_DOCUMENT_PUBLICATION_REJECTED';
  // If BUSY persists after the bounded DB-only retries, do not attempt a
  // second state write into the same locked DB. Other completion errors can fail normally.
  const completionFailed=planningFailureStage==='record-completion';
  if(isSqliteBusyExhausted(error))return {...unresolved,...planningFailureFields(planningFailureStage,error)};
  if(publicationStarted&&!notSent&&!planRejected&&!completionFailed){
   try{
    if(await settleFailure(()=>failUnreservedSave(db,{taskId,officialRequestId,claimStamp:selected.stamp,workerType:'document'})))
      return {state:'failed',taskId,code:'WORKFLOW_DOCUMENT_SAVE_NOT_CONFIRMED',...planningFailureFields(planningFailureStage,error)};
   }catch{/* PDS expiry or operational diagnostics own unresolved database failures. */}
   return {...unresolved,...planningFailureFields(planningFailureStage,error)};
  }
  try{
   const changed=await settleFailure(()=>markWorkflowTaskFailed(db,{taskId,officialRequestId,claimStamp:selected.stamp,workerType:'document',error}));
   if(changed===true)return {state:'failed',taskId,code:completionFailed?'WORKFLOW_DOCUMENT_COMPLETION_RECORD_FAILED':notSent||planRejected?error.message:'WORKFLOW_DOCUMENT_FAILED_BEFORE_PUBLICATION',
    ...planningFailureFields(planningFailureStage,error)};
  }catch{
   // An unconfirmed terminal DB write requires reconciliation as well.
  }
  return {...unresolved,...planningFailureFields(planningFailureStage,error)};
 }
}

export function probePresetDatabase(dbPath){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{protectSchema(db);return true;}finally{db.close();}
}
export async function runDocumentFromPath({dbPath,taskId,officialRequestId,pds,operation,render,signal}){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return await runSelectedDocument({db,taskId,officialRequestId,pds,operation,render,signal});
 }finally{db.close();}
}
