import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {assertDatabasePath,markWorkflowTaskFailed,nextWorkflowTaskFromPath,protectSchema,
 workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {hex,official,validRawPng} from './npc-spritesheet-checkpoint.mjs';

export const spriteRedrawFamily='npc.animation.spritesheet.frame.redraw';
export const spriteRedrawOperation=spriteRedrawFamily+'.render';
export const spriteRedrawKey='npc_spritesheet_frame_redraw_render';
const schema='ngs.npc-spritesheet-frame-redraw.v1';
const pathSpec=/^((?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120})\/spritesheets\/(request\.official\.[a-f0-9]{64})\/(n|ne|e|se|s|sw|w|nw)\/(quarter|pixel|source)\/frames\/(raw|pixel)-(0|[1-9][0-9]?)\.png$/u;
const check=(ok,code='NPC_SPRITESHEET_REDRAW_BINDING_INVALID')=>{if(!ok)throw Error(code);};
export const nextSpriteRedraw=dbPath=>nextWorkflowTaskFromPath(dbPath,{workerType:'image',taskType:spriteRedrawOperation,taskKey:spriteRedrawKey,predecessorKey:null});
const hashString=s=>typeof s==='string'&&hex.test(s);
export const spriteRedrawPromptValid=s=>typeof s==='string'&&s.isWellFormed()&&s.trim().length>0&&s.length<=1000&&Buffer.byteLength(s)<=2000;

function validate(payload){
 check(exact(payload,['schemaVersion','projectId','target','expected','content'])&&payload.schemaVersion===schema&&payload.projectId==='binari');
 const {target,expected,content}=payload;
 check(exact(target,['root','kind','path'])&&target.root==='canonical-files/binari/npcs'&&target.kind==='spritesheet'&&typeof target.path==='string');
 const match=pathSpec.exec(target.path);
 check(match&&match[0]===target.path&&match[1].indexOf('..')===-1&&(match[4]==='pixel')===(match[5]==='pixel'));
 check(exact(expected,['revision','officialRequestId'])&&Number.isSafeInteger(expected.revision)&&expected.revision>=0&&
  typeof expected.officialRequestId==='string'&&official.test(expected.officialRequestId));
 const index=Number(match[6]);
 check(index<16);
 check(exact(content,['sha256','previousSha256','motionPrompt'])&&hashString(content.sha256)&&
  (index===0?content.previousSha256===null:hashString(content.previousSha256))&&spriteRedrawPromptValid(content.motionPrompt));
 return {variant:match[4],index};
}
function claim(db,officialRequestId,taskId){
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare(`SELECT r.*,t.task_input,t.updated_at AS stamp
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE t.official_request_id=? AND t.task_id=? AND t.task_key=? AND t.task_type=? AND t.worker_type='image'
    AND t.depends_on_task_id IS NULL AND t.result_ref IS NULL AND r.state='planned' AND r.reason IS NULL
    AND r.request_type=? AND ${workflowTaskEligibleSql(db,'t')}`)
   .get(officialRequestId,taskId,spriteRedrawKey,spriteRedrawOperation,spriteRedrawFamily);
  if(!row){db.exec('COMMIT');return null;}
  const payload=JSON.parse(row.payload),details=validate(payload);
  check(row.project_id===payload.projectId&&row.schema_version===schema&&row.payload===canonical(payload)&&
   row.task_input===row.payload&&row.payload_sha256===sha(row.payload)&&
   Number.isSafeInteger(row.stamp)&&row.stamp>=0&&row.stamp<Number.MAX_SAFE_INTEGER-1);
  const stamp=Math.max(Date.now(),row.stamp+1);
  check(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
   WHERE official_request_id=? AND task_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(stamp,officialRequestId,taskId,row.stamp).changes===1);
  db.exec('COMMIT');
  return {...details,payload,claim:{officialRequestId,taskId,projectId:row.project_id,payloadSha256:row.payload_sha256,claimStamp:stamp}};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
function complete(db,job,resultRef){
 const {officialRequestId,taskId,claimStamp,payloadSha256}=job.claim;
 check(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
  WHERE official_request_id=? AND task_id=? AND worker_type='image' AND status='running' AND updated_at=?
   AND task_key=? AND task_type=? AND task_input=? AND depends_on_task_id IS NULL AND result_ref IS NULL
   AND EXISTS(SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id
    AND r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.request_type=? AND r.schema_version=?
    AND r.payload_sha256=? AND r.payload=?)`).run(resultRef,Math.max(Date.now(),claimStamp+1),officialRequestId,taskId,
     claimStamp,spriteRedrawKey,spriteRedrawOperation,canonical(job.payload),spriteRedrawFamily,schema,payloadSha256,canonical(job.payload)).changes===1,
  'NPC_SPRITESHEET_REDRAW_COMPLETION_CHANGED');
}
const matchesDimensions=(raw,width,height)=>validRawPng(raw)&&raw.readUInt32BE(16)===width&&raw.readUInt32BE(20)===height;
export async function runSpriteRedraw({dbPath,taskId,officialRequestId,pds,renderSpriteFrame,signal}){
 check(typeof officialRequestId==='string'&&official.test(officialRequestId)&&taskId==='workflow.task.'+sha(canonical([officialRequestId,spriteRedrawKey])));
 check(typeof renderSpriteFrame==='function');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');protectSchema(db);
  if(signal?.aborted)return {state:'stopping',taskId};
  const job=await retrySqliteBusy(()=>claim(db,officialRequestId,taskId),taskId);
  if(!job)return {state:'not_claimable',taskId};
  let sent=false;
  const resultRef='binari/npcs/'+job.payload.target.path;
  const observed=receipt=>exact(receipt,['ok','resultRef'])&&receipt.ok===true&&receipt.resultRef===resultRef;
  const markCompleted=async()=>{
   await retrySqliteBusy(()=>complete(db,job,resultRef),taskId);
   return {state:'completed',taskId,resultRef};
  };
  try{
   // Before any paid render, recover a proven prior write (or finish a
   // partial server-side publish) under this exact current claim.
   sent=true;
   const result=await pds.readSpriteFrameRedrawResult(job.claim,signal);
   if(result!==null){
    check(observed(result),'NPC_SPRITESHEET_REDRAW_PUBLICATION_UNCONFIRMED');
    return await markCompleted();
   }
   sent=false;
   const {width,height,...payload}=(await pds.readSpriteFrameRedraw(job.claim,signal))??{};
   check(canonical(payload)===canonical(job.payload)&&Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&
    width>0&&height>0&&width<=1024&&height<=1024,'NPC_SPRITESHEET_REDRAW_BASIS_UNVERIFIED');
   const ref=async(source,hash)=>{
    const bytes=await pds.readSpriteFrameRedrawAsset(job.claim,source,signal);
    check(validRawPng(bytes)&&sha(bytes)===hash&&
     (source!=='current'||matchesDimensions(bytes,width,height)),'NPC_SPRITESHEET_REDRAW_REFERENCE_CHANGED');
    return {assetId:hash+'.png',sha256:hash,base64:bytes.toString('base64')};
   };
   const {sha256,previousSha256,motionPrompt}=job.payload.content;
   const current=await ref('current',sha256);
   const previous=job.index===0?null:await ref('previous',previousSha256);
   check(!signal?.aborted,'WORKFLOW_IMAGE_CANCELLED');
   const png=await renderSpriteFrame({motionPrompt,variant:job.variant,width,height,current,previous},{signal});
   check(matchesDimensions(png,width,height)&&png[24]===8&&png[25]===6,'NPC_SPRITESHEET_REDRAW_OUTPUT_INVALID');
   check(!signal?.aborted,'WORKFLOW_IMAGE_CANCELLED');
   sent=true;
   const receipt=await pds.publishSpriteFrameRedraw(job.claim,{base64:png.toString('base64'),bytes:png.length,sha256:sha(png)},signal)
    .catch(()=>null);
   if(!observed(receipt)){
    const recovered=await pds.readSpriteFrameRedrawResult(job.claim,signal);
    check(observed(recovered),'NPC_SPRITESHEET_REDRAW_PUBLICATION_UNCONFIRMED');
   }
   return await markCompleted();
  }catch(error){
   const code=/^(?:NPC_SPRITESHEET_REDRAW|WORKFLOW_IMAGE)_[A-Z0-9_]{1,80}$/u.test(error?.message)?error.message:'NPC_SPRITESHEET_REDRAW_EXECUTION_FAILED';
   if(sent)return {state:'requires_reconciliation',taskId,code};
   const failed=await retrySqliteBusy(()=>markWorkflowTaskFailed(db,{...job.claim,workerType:'image',error}),taskId);
   return {state:failed?'failed':'not_claimable',taskId,code};
  }
 }finally{db.close();}
}
