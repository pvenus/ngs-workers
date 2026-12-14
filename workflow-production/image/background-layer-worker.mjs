import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {layerCreateType,isRetiredLayerCreation,layerUpdateType,layerImageType,layerImageSchema,layerImageKey,layerOfficialChildId,layerChildKey,layerOfficial,layerManifest,matchesLayerPath,layerHash,isGroundPropPipeline,replacementIndices,visionLayerGroup,visionLayerMasterConceptId,layerMasterConceptId,validateLayer} from './background-layer-envelope.mjs';
import {backgroundPngShape} from './background-qhd.mjs';
import {isLayerCanvas,isNativeFarCanvas} from './background-layer-aspect.mjs';
import {finishPortraitRead,hasPortraitReadOwner} from './portrait-read-owner.mjs';
import {assertDatabasePath,protectSchema,nextWorkflowTaskFromPath,oldestRunnable,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {settleFailure} from './failure-state.mjs';

export const backgroundLayerOperation=layerImageType;
const workerType='image';
const expect=(ok,message='BACKGROUND_LAYER_IMAGE_BINDING_INVALID')=>{if(!ok)throw Error(message);};
const keyset=(v,keys)=>v&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));

const detailJobs={
 'detail-three':[['far','far',1,2],['middle','middle',3,4],['near','near',5,6]],
 'detail-middle-three':[['far','far',1,2],['middle-path','middle',3,3],['middle-background','middle',4,4],
  ['middle-props','middle',5,5],['near','near',6,7]],
};
const depthTask=(parent,depth)=>'workflow.task.'+sha(canonical([parent,'background.layer.detail-depth',depth]));
const stageKey=i=>layerImageKey+'_'+i;
const singleId=(parent,i,id)=>'workflow.task.'+sha(canonical([parent,'background.layer.render-image',i,id]));
const accept=(kind,payload)=>kind!==layerCreateType||!isRetiredLayerCreation(JSON.parse(payload));
export const nextBackgroundLayerImage=dbPath=>oldestRunnable(dbPath,[
 nextWorkflowTaskFromPath(dbPath,{workerType,accept,taskType:layerImageType,taskKey:layerImageKey,predecessorKey:null}),
 ...Array.from({length:12},(_,i)=>nextWorkflowTaskFromPath(dbPath,
  {workerType,accept,taskType:layerImageType,taskKey:stageKey(i),predecessorKey:i?stageKey(i-1):null})),
 ...[1,2,3].map(i=>nextWorkflowTaskFromPath(dbPath,
  {workerType,accept:(kind,payload)=>accept(kind,payload)&&JSON.parse(payload).depthGroup==='regenerate-three',
   taskType:layerImageType,taskKey:stageKey(i),predecessorKey:null,requestType:layerCreateType})),
 // Replacement deliberately keeps semantic indices without scheduling the original.
 ...[1,2,3].map(i=>nextWorkflowTaskFromPath(dbPath,
  {workerType,accept,taskType:layerImageType,taskKey:stageKey(i),predecessorKey:null,requestType:layerUpdateType})),
 ...Array.from({length:7},(_,i)=>nextWorkflowTaskFromPath(dbPath,
  {workerType,accept,taskType:layerImageType,taskKey:stageKey(i+2),predecessorKey:stageKey(0)})),
])[0]??null;

function candidate(db,{officialRequestId,taskId},stamp=null){
 const r=db.prepare(`SELECT r.request_type,r.project_id,r.registered_at,r.schema_version,r.payload,r.payload_sha256,t.*
   FROM workflow_runs r JOIN workflow_tasks t USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND t.official_request_id=? AND t.task_id=? AND t.result_ref IS NULL
   AND (? IS NULL AND ${workflowTaskEligibleSql(db,'t')} OR t.status='running' AND t.updated_at=?)`)
  .get(officialRequestId,taskId,stamp,stamp);
 if(!r)return null;
 if(['background.layer.workflow','background.layer.update'].includes(r.request_type)){
  if(!accept(r.request_type,r.payload))return null;
  const parent=validateLayer(r.request_type,JSON.parse(r.payload),r.project_id);
  const slot=JSON.parse(r.task_input);
  if(Object.hasOwn(detailJobs,parent.depthGroup)&&slot.batch===true){
   const jobs=detailJobs[parent.depthGroup],i=slot.index;
   const [depth,role,first,last]=jobs[i]??[];
   expect(Number.isInteger(i)&&depth&&r.project_id==='binari'&&canonical(parent)===r.payload&&sha(r.payload)===r.payload_sha256&&
    canonical({index:i,id:depth,role,batch:true})===r.task_input&&r.task_type===layerImageType&&r.worker_type===workerType&&
    r.task_key===stageKey(i)&&taskId===depthTask(officialRequestId,depth)&&
    r.depends_on_task_id===(i?depthTask(officialRequestId,jobs[i-1][0]):null)&&
    Object.keys(r).filter(k=>k.startsWith('depends_on_task_id_')).every(k=>r[k]===null));
   const bundleId='background.layers.'+sha(canonical(['background.layer.workflow',officialRequestId]));
   const slots=parent.layers.slice(first-1,last).map((l,j)=>({...l,index:first+j}));
   if(i===0)slots.unshift({id:'original',role:'original',index:0,direction:parent.scene});
   return {r,batch:slots.map(l=>({...l,masterConceptId:layerMasterConceptId,parentId:officialRequestId,bundleId,title:parent.title})),originalPin:parent.reference.sha256,middleThree:parent.depthGroup==='detail-middle-three'};
  }
  const stages=[{id:'original',role:'original',direction:parent.scene},...parent.layers];
  const independent=parent.depthGroup==='detail-middle-three';
  const nearThree=independent&&!!db.prepare('SELECT 1 FROM workflow_tasks WHERE official_request_id=? AND task_key=?').get(officialRequestId,stageKey(8));
  if(nearThree)stages.splice(6,0,{id:'near-background',role:'near',direction:slot.direction});
  const detailSheet=parent.depthGroup==='detail-prop-sheet';
  const variant=parent.depthGroup==='regenerate-three'&&
   !db.prepare('SELECT 1 FROM workflow_tasks WHERE official_request_id=? AND task_key=?').get(officialRequestId,stageKey(0));
  const i=slot.index,l=stages[i],replacement=replacementIndices(parent.replaceSection),twoPlate=isGroundPropPipeline(parent),fromOriginal=independent||twoPlate||detailSheet;
  expect(Number.isInteger(i)&&l&&(!variant||i>0)&&(!replacement||replacement.includes(i))&&r.project_id==='binari'&&canonical(parent)===r.payload&&sha(r.payload)===r.payload_sha256&&
   canonical({index:i,id:l.id,role:l.role,...(nearThree&&i===6?{direction:l.direction}:{})})===r.task_input&&r.task_type===layerImageType&&r.worker_type===workerType&&
   r.task_key===stageKey(i)&&taskId===singleId(officialRequestId,i,l.id)&&
   r.depends_on_task_id===(!replacement&&!variant&&i?singleId(officialRequestId,fromOriginal?0:i-1,stages[fromOriginal?0:i-1].id):null)&&
   Object.keys(r).filter(k=>k.startsWith('depends_on_task_id_')).every(k=>r[k]===null));
  const detailFar=detailSheet&&['sky','distant-scenery'].includes(l.id);
  return {r,single:true,freshOriginal:twoPlate&&i===0,depthStage:twoPlate&&i===1,stagedDepth:twoPlate&&i===1,wholePlate:twoPlate&&i>=2?l.id:null,propSheet:detailSheet&&l.id==='prop-sheet',stagedSplit:i>0&&(parent.depthGroup==='split-six'||independent||detailFar),middleThree:independent&&l.id.startsWith('middle-'),nearThree:nearThree&&l.id.startsWith('near-'),regenerateDepth:i>0&&parent.depthGroup==='regenerate-three',reuse:i===0?parent.reference:null,sceneReference:i===0?parent.sceneReference:null,vision:i>0&&visionLayerGroup(parent.depthGroup),scene:parent.scene,sharedFar:parent.depthGroup==='split-seven-far'&&['sky','distant-scenery','near-backdrop'].includes(l.id),splitRole:(detailFar||(i>0&&['split-six','split-seven','split-seven-far','detail-middle-three'].includes(parent.depthGroup)))?l.id:null,p:{...l,masterConceptId:visionLayerGroup(parent.depthGroup)?visionLayerMasterConceptId:layerMasterConceptId,index:i,parentId:officialRequestId,title:parent.title,
   ...(i&&parent.aspectRatio?{aspectRatio:parent.aspectRatio}:{}),
   bundleId:parent.targetId??'background.layers.'+sha(canonical(['background.layer.workflow',officialRequestId]))}};
 }
 const p=validateLayer(layerImageType,JSON.parse(r.payload),r.project_id);
 expect(r.request_type===layerImageType&&r.schema_version===layerImageSchema&&canonical(p)===r.payload&&sha(r.payload)===r.payload_sha256&&
  r.task_input===r.payload&&r.task_type===layerImageType&&r.worker_type===workerType&&r.task_key===layerImageKey&&
  Object.keys(r).filter(k=>k.startsWith('depends_on_task_id')).every(k=>r[k]===null)&&
  layerOfficialChildId(layerChildKey(p.parentId,p.index))===officialRequestId&&
  db.prepare('SELECT COUNT(*) AS n FROM workflow_tasks WHERE official_request_id=?').get(officialRequestId).n===1);
 return {r,p};
}

function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const result=fn();db.exec('COMMIT');return result;}
 catch(e){db.exec('ROLLBACK');throw e;}
}

const depthPurpose=Object.freeze({
 far:'Build a continuous opaque distant environment: skyline, deep terrain or distant structures when appropriate. Do not paint near ground or isolated props into this backing.',
 middle:'Paint a new coherent mid-distance environment that connects the remote scenery to the playable area, such as slopes, terrain edges or paths. Reserve isolated foreground silhouettes and separately placed interactive props for other assets.',
 near:'Paint only a fresh continuous edge treatment or environmental framing, keeping the center and walkable sight lines open. Prefer atmosphere, subtle ground edges and low masses; do not fill space with a large isolated prop.',
 occluder:'Paint only the separately requested environmental occlusion while keeping its surroundings truly transparent.',
});

export function layerPrompt(p,splitRole=null){
 if(splitRole!==null)return 'Art direction within this single selected plane only: '+p.direction;
 return 'Use this one pinned master concept and produce a single still. '+(p.aspectRatio?'Author a '+p.aspectRatio+' panorama at native resolution, with all useful composition within the intended horizontal frame and no stretching. ':'Use the fixed 16:9 QHD reference canvas. ')+
  'Use soft painterly large value shapes and shared palette, lighting, brushwork and edge hierarchy. '+
  (p.index===0?'Paint the complete camera and art-direction reference. It is a visual guide for three new coordinated environment paintings, not an image to cut apart. ':
   'Paint one new companion environment layer from scratch. Use the attached original as a reference for projection, horizon, scene direction, palette, light and brushwork. Do not extract, mask, trace, clone pixels, or replicate the original object silhouettes and exact placement. Invent compatible scenery restricted to this depth and keep composition compatible when the layers are combined. Do not duplicate a large object at multiple depths or bake separate gameplay props into the environment. '+
   (p.id?.startsWith('far-')&&p.role==='middle'?'Keep this companion in the distance; paint a new subordinate hill or remote terrain layer without playable foreground. ':depthPurpose[p.role]??'')+' ')+
  (['original','far'].includes(p.role)?'Keep the backing opaque. ':'Keep true empty alpha outside the artwork. ')+
  'Do not bake dramatic darkening, blur, shader effects, or reduced output resolution into the source art. Do not render sprites, overlays or writing. Layer brief: '+p.direction;
}

const acceptedGeometry=(w,h,p,nativeFar)=>nativeFar?isNativeFarCanvas(w,h):isLayerCanvas(w,h,p.aspectRatio);
function publicationMatches(receipt,p,expectedHash,nativeFar,flexAlpha,draft=false){
 const path=layerManifest(p.bundleId,p.parentId,p.index,draft?"prop-sheet-rendered":p.id);
 return keyset(receipt,['schemaVersion','status','childKey','parentId','bundleId','index','path','sha256','originalSha256','masterSha256','width','height','alpha'])&&
  receipt.schemaVersion==='ngs.background-layer-published.v1'&&receipt.status==='published'&&
  receipt.childKey===layerChildKey(p.parentId,p.index)&&['parentId','bundleId','index','originalSha256','masterSha256'].every(k=>receipt[k]===p[k])&&
  matchesLayerPath(receipt.path,path)&&layerHash(receipt.sha256)&&receipt.sha256===expectedHash&&
  acceptedGeometry(receipt.width,receipt.height,p,nativeFar)&&
  (flexAlpha?['opaque','transparency'].includes(receipt.alpha):receipt.alpha===(['original','far'].includes(p.role)?'opaque':'transparency'));
}

function readPinnedReference(reference,expected){
 expect(keyset(reference,['sha256','assetId','base64'])&&layerHash(expected)&&reference.sha256===expected&&
  reference.assetId===expected+'.png'&&typeof reference.base64==='string'&&reference.base64.length<=4*Math.ceil(16*1024*1024/3));
 const raw=Buffer.from(reference.base64,'base64'),shape=backgroundPngShape(raw);
 expect(sha(raw)===expected&&shape.width===2560&&shape.height===1440);
 return raw;
}

export async function runBackgroundLayerImage({dbPath,officialRequestId,taskId,pds,renderBackgroundLayer,signal}){
 expect(layerOfficial(officialRequestId)&&typeof taskId==='string'&&/^workflow\.task\.[a-f0-9]{64}$/.test(taskId));
 expect(typeof renderBackgroundLayer==='function'&&['readBackgroundLayer','publishBackgroundLayer','reconcileBackgroundLayer'].every(k=>typeof pds?.[k]==='function'));
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const target={officialRequestId,taskId};
  const claimed=tx(db,()=>{
   const c=candidate(db,target);if(!c)return null;
   const claimStamp=Math.max(Date.now(),c.r.updated_at+1),owner=hasPortraitReadOwner(db);
   expect(Number.isSafeInteger(claimStamp)&&claimStamp<Number.MAX_SAFE_INTEGER&&c.r.registered_at<=claimStamp);
   expect(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${owner?',portrait_read_owner_pid=?':''}
     WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
    .run(claimStamp,...(owner?[process.pid]:[]),taskId,officialRequestId,c.r.updated_at).changes===1);
   return {...c,owner,claim:{officialRequestId,taskId,projectId:'binari',payloadSha256:c.r.payload_sha256,claimStamp}};
  });
  if(!claimed)return {state:'not_claimable',taskId};
  const {claim,single}=claimed;let p=claimed.p,owner=claimed.owner,sent=false;
  const current=()=>expect(candidate(db,target,claim.claimStamp)?.r.payload===claimed.r.payload);
  try{
   const bound=await pds.readBackgroundLayer(claim,signal);
   if(claimed.batch){
    const {batch,design,reference,saved}=bound??{};
    expect(Array.isArray(batch)&&batch.length===claimed.batch.length&&Array.isArray(saved)&&saved.length===batch.length);
    const slots=batch.map((input,i)=>{
     expect(Object.entries(claimed.batch[i]).every(([k,v])=>input?.[k]===v));
     const p=validateLayer(layerImageType,input,'binari');
     expect(design?.categoryId===p.masterConceptId&&design.sha256===p.masterSha256&&typeof design.markdown==='string'&&sha(design.markdown)===design.sha256);
     if(p.index)readPinnedReference(reference,p.originalSha256);
     return p;
    });
    const outputHashes=[],artifacts=[];
    // A depth job is claimed once and can publish more than one PNG under one save reservation.
    // On retry, immutable members already written by Filex are verified and not rendered again.
    for(const [i,p] of slots.entries()){
     const known=saved[i];
     if(!p.index){outputHashes.push(claimed.originalPin);continue;}
     const flexAlpha=p.id==='middle-props';
     if(known){
      expect(publicationMatches(known,p,known.sha256,false,flexAlpha));
      artifacts.push(null);outputHashes.push(known.sha256);continue;
     }
     current();signal?.throwIfAborted();
     const png=await renderBackgroundLayer({title:p.title,prompt:layerPrompt(p,p.id),design,role:p.role,
      originalSha256:p.originalSha256,splitRole:p.id,stagedSplit:true,...(claimed.middleThree&&p.id.startsWith('middle-')?{stagedMiddleThree:true}:{}),reference},{signal});
     const {width,height}=backgroundPngShape(png),sha256=sha(png);
     expect(acceptedGeometry(width,height,p,false)&&sha256!==p.originalSha256&&!outputHashes.includes(sha256));
     artifacts.push({sha256,base64:png.toString('base64')});outputHashes.push(sha256);
    }
    current();signal?.throwIfAborted();
    if(owner){expect(await settleFailure(()=>finishPortraitRead(db,claim)));owner=false;}
    sent=true;
    const valid=result=>Array.isArray(result?.receipts)&&result.receipts.length===slots.length&&
     slots.every((p,i)=>publicationMatches(result.receipts[i],p,outputHashes[i],false,p.id==='middle-props'));
    let proof;
    try{const result=await pds.publishBackgroundLayer(claim,artifacts);if(valid(result))proof=result;}catch{}
    if(!proof)try{const result=await pds.reconcileBackgroundLayer(claim,signal);if(valid(result))proof=result;}catch{}
    expect(proof,'BACKGROUND_LAYER_SAVE_UNCONFIRMED');
    const path=proof.receipts.at(-1).path;
    await retrySqliteBusy(()=>tx(db,()=>{
     current();
     expect(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
      WHERE task_id=? AND official_request_id=? AND status='running' AND result_ref IS NULL AND updated_at=?`)
      .run(path,Math.max(Date.now(),claim.claimStamp+1),taskId,officialRequestId,claim.claimStamp).changes===1);
    }),taskId);
    return {state:'completed',taskId,resultRef:path};
   }
   const {design,reference,excludedReferences}=bound??{};
   const reuse=claimed.reuse;
   if(single){
    expect(bound?.input&&Object.entries(p).every(([k,v])=>bound.input[k]===v));
    p=validateLayer(layerImageType,bound.input,'binari');
   }
   expect((single||canonical(bound?.input??null)===claimed.r.payload)&&design?.categoryId===p.masterConceptId&&
    design.sha256===p.masterSha256&&typeof design.markdown==='string'&&sha(design.markdown)===design.sha256);
   const expectedRef=reuse?.sha256??claimed.sceneReference?.sha256??p.originalSha256;
   let referenceBytes;
   if(p.index||reuse||claimed.sceneReference)referenceBytes=readPinnedReference(reference,expectedRef);
   else expect(reference===undefined);
   expect(excludedReferences===undefined);
   current();signal?.throwIfAborted();
   const checkSeparation=claimed.wholePlate==='whole-props'||claimed.stagedSplit&&(claimed.middleThree||claimed.nearThree)&&/^(middle|near)-(props|background)$/.test(p.id)&&
    !!db.prepare("SELECT 1 FROM workflow_tasks WHERE official_request_id=? AND task_key=?").get(officialRequestId,stageKey(8));
   const phase=async value=>retrySqliteBusy(()=>tx(db,()=>{
    current();
    if(!db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='blocked_detail'))db.exec('ALTER TABLE workflow_tasks ADD COLUMN blocked_detail TEXT');
    expect(db.prepare('UPDATE workflow_tasks SET blocked_detail=? WHERE task_id=? AND official_request_id=? AND updated_at=?')
     .run(claim.claimStamp+':'+value,taskId,officialRequestId,claim.claimStamp).changes===1);
   }),taskId);
   const png=reuse?referenceBytes:await renderBackgroundLayer({title:p.title,prompt:claimed.vision?claimed.scene+' / '+p.direction:(claimed.propSheet||claimed.wholePlate||claimed.depthStage||claimed.regenerateDepth)?p.direction:layerPrompt(p,claimed.splitRole??null),design,role:p.role,originalSha256:p.originalSha256,
    ...(claimed.wholePlate?{wholePlate:claimed.wholePlate}:{}),...(claimed.propSheet?{propSheet:true}:{}),
    ...(claimed.splitRole?{splitRole:claimed.splitRole}:{}),
    ...(claimed.sharedFar?{sharedFar:true}:{}),
    ...(claimed.freshOriginal?{adaptiveOriginal:true}:{}),
    ...(claimed.sceneReference?{sceneReferenceViewpoint:claimed.sceneReference.viewpoint}:{}),
    ...(claimed.depthStage?{depthStage:true}:{}),...(claimed.stagedDepth?{stagedDepth:true}:{}),...(claimed.stagedSplit?{stagedSplit:true}:{}),...(claimed.middleThree?{stagedMiddleThree:true}:{}),...(claimed.nearThree?{stagedNearThree:true}:{}),...(claimed.regenerateDepth?{regenerateDepth:true}:{}),
    ...(claimed.vision?{visionRole:p.id}:{}),
    ...(p.aspectRatio?{aspectRatio:p.aspectRatio}:{}),...(reference?{reference}:{})},{signal,...(checkSeparation?{onSeparationPhase:phase}:{})});
   const absentReason=p.id==='whole-props'?'no_props':p.id.endsWith('-props')?'no_architecture':'no_nature';
   const skipped=checkSeparation&&keyset(png,['skipped','originalSha256'])&&png.skipped===absentReason&&png.originalSha256===p.originalSha256;
   let encoded;
   if(skipped)encoded=png;
   else{
    const {width,height}=backgroundPngShape(png);
    encoded={sha256:sha(png),base64:png.toString('base64')};
    expect(acceptedGeometry(width,height,p,false)&&encoded.sha256!==p.originalSha256&&encoded.sha256!==claimed.sceneReference?.sha256);
   }
   current();signal?.throwIfAborted();
   if(owner){expect(await settleFailure(()=>finishPortraitRead(db,claim)));owner=false;}
   sent=true;
   const draft=claimed.propSheet&&!!db.prepare(`SELECT 1 FROM workflow_tasks
    WHERE official_request_id=? AND depends_on_task_id=? AND task_type='background.prop-sheet.upscale' AND worker_type='upscale'`).get(officialRequestId,taskId);
   const flexAlpha=claimed.splitRole==='middle-props'&&!claimed.vision;
   const verified=r=>skipped?keyset(r,['schemaVersion','status','childKey','parentId','bundleId','index','path','originalSha256','masterSha256','reason'])&&
    r.schemaVersion==='ngs.background-layer-published.v1'&&r.status==='skipped'&&r.reason===absentReason&&r.childKey===layerChildKey(p.parentId,p.index)&&
    matchesLayerPath(r.path,layerManifest(p.bundleId,p.parentId,p.index,p.id))&&['parentId','bundleId','index','originalSha256','masterSha256'].every(k=>r[k]===p[k]):
    publicationMatches(r,p,encoded.sha256,false,flexAlpha,draft);
   let proof;
   for(let i=0;i<2&&!proof;i++){
    try{const r=await pds.publishBackgroundLayer(claim,encoded);
     if(verified(r))proof=r;}catch{}
   }
   if(!proof){
    try{const r=await pds.reconcileBackgroundLayer(claim,signal);
     if(verified(r))proof=r;
    }catch{}
   }
   expect(proof,'BACKGROUND_LAYER_SAVE_UNCONFIRMED');
   await retrySqliteBusy(()=>tx(db,()=>{
    current();
    const stamp=Math.max(Date.now(),claim.claimStamp+1);
    expect(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${skipped?',blocked_detail=?':''}${saveReservationClearSql(db)}
     WHERE task_id=? AND official_request_id=? AND status='running' AND result_ref IS NULL AND updated_at=?`)
     .run(proof.path,stamp,...(skipped?[stamp+':'+absentReason]:[]),taskId,officialRequestId,claim.claimStamp).changes===1);
   }),taskId);
   return {state:'completed',taskId,resultRef:proof.path};
  }catch(error){
   if(sent){
    // Only the writer's claim-bound receipt check can safely return an
    // unconfirmed save to the retry queue. An outage alone proves nothing.
    try{
     const recovered=await pds.recoverBackgroundLayer?.(claim,signal);
     if(recovered?.state==='failed'&&recovered.taskId===taskId)
      return {state:'failed',taskId,code:'BACKGROUND_LAYER_SAVE_NOT_PUBLISHED'};
    }catch{/* Keep an ambiguous or published result protected from retry. */}
    return {state:'save_unconfirmed',taskId,code:'BACKGROUND_LAYER_SAVE_UNCONFIRMED'};
   }
   const failed=await settleFailure(()=>owner?finishPortraitRead(db,claim,{failed:true,error}):markWorkflowTaskFailed(db,{...claim,workerType,error}));
   return {state:failed?'failed':'not_claimable',taskId,code:'BACKGROUND_LAYER_IMAGE_FAILED'};
  }
 }finally{db.close();}
}
