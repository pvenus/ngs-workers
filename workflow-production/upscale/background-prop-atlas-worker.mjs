import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from '../image/vendor/planner-f24d23a/envelope.mjs';
import {layerChildKey,layerCreateType,layerHash,layerImageKey,layerImageType,layerManifest,matchesLayerPath,layerMasterConceptId,layerOfficial,layerSetId,layerUpdateType,validateLayer} from '../image/background-layer-envelope.mjs';
import {assertDatabasePath,protectSchema,nextWorkflowTaskFromPath,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from '../animation/workflow-ready.mjs';
import {retrySqliteBusy,saveReservationClearSql} from '../image/sqlite-busy-retry.mjs';
import {atlasMaxBytes,propAtlasShape} from './background-prop-atlas-render.mjs';

const workerType='upscale',taskType='background.prop-sheet.upscale',taskKey='background_prop_sheet_upscale';
const slot={index:3,id:'prop-sheet',role:'near'};
const digest=(oid,type)=>'workflow.task.'+sha(canonical([oid,type,3,'prop-sheet']));
const need=(ok,code='BACKGROUND_PROP_ATLAS_BINDING_INVALID')=>{if(!ok)throw Error(code);};
export const nextBackgroundPropAtlas=dbPath=>nextWorkflowTaskFromPath(dbPath,{workerType,taskType,taskKey,predecessorKey:`${layerImageKey}_3`});
const draftRef=(bundleId,oid)=>layerManifest(bundleId,oid,3,'prop-sheet-rendered');
function tx(db,action){
 db.exec('BEGIN IMMEDIATE');
 try{const result=action();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}
}
const route='/v1/background-layers/ownership/workflow';
export function backgroundPropAtlasPorts(call){
 return {
  read:(claim,signal)=>call(route+'/read',{body:{claim},signal,timeout:45000,maxJsonBytes:25*1024*1024}),
  publish:(claim,artifact,signal)=>call(route+'/publish',{body:{claim,artifact},signal,timeout:180000,maxJsonBytes:4096}),
  reconcile:(claim,signal)=>call(route+'/reconcile',{body:{claim},signal,timeout:20000,maxJsonBytes:4096}),
 };
}
export async function runBackgroundPropAtlas({dbPath,officialRequestId,taskId,signal,ports,render}){
 need(layerOfficial(officialRequestId)&&taskId===digest(officialRequestId,taskType));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 let claim,sent=false;
 try{
  db.exec('PRAGMA busy_timeout=5000');protectSchema(db);
  signal.throwIfAborted();
  const binding=await retrySqliteBusy(()=>tx(db,()=>{
   const r=db.prepare(`SELECT r.request_type,r.project_id,r.payload,r.payload_sha256,r.schema_version,r.registered_at,t.*,prev.result_ref AS sourceRef
    FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    JOIN workflow_tasks prev ON prev.task_id=t.depends_on_task_id AND prev.official_request_id=t.official_request_id
    WHERE r.state='planned' AND r.reason IS NULL AND r.project_id='binari' AND r.official_request_id=?
    AND r.request_type IN (?,?) AND t.task_id=? AND t.task_type=? AND t.task_key=? AND t.worker_type=? AND t.result_ref IS NULL
    AND prev.task_id=? AND prev.task_key=? AND prev.task_type=? AND prev.worker_type='image' AND prev.status='completed'
    AND ${workflowTaskEligibleSql(db,'t')}`).get(officialRequestId,layerCreateType,layerUpdateType,taskId,taskType,taskKey,workerType,
      digest(officialRequestId,'background.layer.render-image'),layerImageKey+'_3',layerImageType);
   if(!r)return null;
   const parent=validateLayer(r.request_type,JSON.parse(r.payload),r.project_id);
   const bundleId=parent.targetId??layerSetId(officialRequestId);
   need(canonical(parent)===r.payload&&sha(r.payload)===r.payload_sha256&&r.schema_version===parent.schemaVersion&&
    r.task_input===canonical(slot)&&parent.depthGroup==='detail-prop-sheet'&&(r.request_type===layerCreateType||parent.replaceSection==='props')&&
    matchesLayerPath(r.sourceRef,draftRef(bundleId,officialRequestId))&&Object.keys(r).filter(k=>k.startsWith('depends_on_task_id_')).every(k=>r[k]===null));
   const stamp=Math.max(Date.now(),r.updated_at+1);
   need(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
     WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
     .run(stamp,taskId,officialRequestId,r.updated_at).changes===1);
   claim={taskId,officialRequestId,projectId:'binari',payloadSha256:r.payload_sha256,claimStamp:stamp};
   return {bundleId,title:parent.title,direction:parent.layers[slot.index-1].direction};
  }),taskId);
  if(!binding)return {state:'stale',taskId};
  const {bundleId,title,direction}=binding;
  const {input,reference}=await ports.read(claim,signal);
  const p=validateLayer(layerImageType,input,'binari');
  need(p.id===slot.id&&p.index===slot.index&&p.role===slot.role&&p.bundleId===bundleId&&p.parentId===officialRequestId&&p.title===title&&p.direction===direction&&p.masterConceptId===layerMasterConceptId);
  need(layerHash(reference?.sha256)&&reference.sha256!==p.originalSha256&&typeof reference.base64==='string'&&
   reference.base64.length<=4*Math.ceil(16*1024*1024/3),'BACKGROUND_PROP_ATLAS_SOURCE_INVALID');
  const raw=Buffer.from(reference.base64,'base64');
  need(sha(raw)===reference.sha256,'BACKGROUND_PROP_ATLAS_SOURCE_CHANGED');
  propAtlasShape(raw,2560,1440);
  const scaled=await render(raw,{signal});
  propAtlasShape(scaled,5120,2880);
  need(scaled.length<=atlasMaxBytes,'BACKGROUND_PROP_ATLAS_OUTPUT_INVALID');
  const artifact={sha256:sha(scaled),base64:scaled.toString('base64')};
  const resultRef=layerManifest(bundleId,officialRequestId,slot.index,slot.id);
  const verified=r=>r?.schemaVersion==='ngs.background-layer-published.v1'&&r.status==='published'&&
   r.childKey===layerChildKey(officialRequestId,slot.index)&&matchesLayerPath(r.path,resultRef)&&r.parentId===officialRequestId&&r.bundleId===bundleId&&
   r.index===slot.index&&r.sha256===artifact.sha256&&r.width===5120&&r.height===2880&&r.alpha==='transparency'&&
   r.originalSha256===p.originalSha256&&r.masterSha256===p.masterSha256;
  signal.throwIfAborted();
  sent=true;
  let result;
  try{result=await ports.publish(claim,artifact,signal);}catch{}
  if(!verified(result))result=await ports.reconcile(claim,signal);
  need(verified(result),'BACKGROUND_PROP_ATLAS_SAVE_UNCONFIRMED');
  need(await retrySqliteBusy(()=>db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
    WHERE official_request_id=? AND task_id=? AND status='running' AND updated_at=? AND result_ref IS NULL
    AND EXISTS(SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id AND r.state='planned' AND r.reason IS NULL AND r.payload_sha256=?)`)
   .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),officialRequestId,taskId,claim.claimStamp,claim.payloadSha256).changes===1,taskId),
   'BACKGROUND_PROP_ATLAS_SAVE_UNCONFIRMED');
  return {state:'completed',taskId,resultRef};
 }catch(error){
  const code=/^(?:BACKGROUND_(?:PROP_ATLAS|SEEDVR2)|I2V_PNG)_[A-Z0-9_]+$/.test(error?.message??'')?error.message:'BACKGROUND_PROP_ATLAS_FAILED';
  if(error?.rendererJoined===false)return {state:'requires_reconciliation',taskId,rendererStop:'unknown',code};
  if(sent)return {state:'save_unconfirmed',taskId,code:'BACKGROUND_PROP_ATLAS_SAVE_UNCONFIRMED'};
  if(claim&&await retrySqliteBusy(()=>markWorkflowTaskFailed(db,{...claim,workerType}),taskId))return {state:'failed',taskId,code};
  return {state:'stale',taskId,code};
 }finally{db.close();}
}
