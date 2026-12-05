import {backgroundQhdBytes,backgroundQhdProof,backgroundQhdWan,isBackgroundQhd,resizeBackgroundQhd} from './background-qhd.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
/** Cinematic sequence lane: one Wan run; background finals additionally require a real 2x postprocess. */
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';
import {png,maxImageBytes,maxFrameBytes,maxBundleBytes} from './i2v-worker.mjs';
import {backgroundUpscaleModel,backgroundUpscaleScale,backgroundUpscaleMaxBytes,backgroundAnimationPixelMethod} from './upscale-contract.mjs';
import {sequenceCheckpoints} from './sequence-checkpoint.mjs';
import {validCutscenePrompt} from './cutscene-i2v.mjs';
import {WAN_I2V_FPS,WAN_I2V_LENGTH,WAN_CINEMATIC_FPS,WAN_CINEMATIC_LENGTH,WAN_I2V_SHORT_LENGTH,WAN_I2V_CINEMATIC_FRAMING,WAN_I2V_CINEMATIC_SIZE} from './i2v-wan-graph.mjs';

export const sequenceType='cinematic.sequence.generate',sequenceSchema='ngs.cinematic-sequence-generate.v1';
const namedSchema='ngs.cinematic-sequence-generate.v2',native81Schema='ngs.cinematic-sequence-generate.v3';
const settingsSchema='ngs.cinematic-sequence-generate.v4',namedSchemas=[namedSchema,native81Schema,settingsSchema];
const validSettings=v=>[16,24].includes(v?.fps)&&[4,8,12,16,20].includes(v?.steps)&&Number.isInteger(v?.frameCount)&&v.frameCount>=17&&v.frameCount<=81&&(v.frameCount-1)%4===0;
const nativePlayback=(schema)=>({durationFrames:schema===native81Schema?WAN_CINEMATIC_LENGTH:WAN_I2V_LENGTH,speedCurve:[{frame:0,rate:1}],cameraCurve:[{frame:0,zoom:1,x:.5,y:.5}]});
const validTitle=t=>typeof t==='string'&&t.isWellFormed()&&t===t.trim()&&[...t].length>=1&&[...t].length<=120&&Buffer.byteLength(t)<=480&&!/[\x00-\x1F\x7F]/u.test(t);
export function cinematicUpscaleTitle(original,now=Date.now()){
 const stamp=new Date(now+9*60*60*1000).toISOString().slice(0,19).replace('T',' ')+' KST';
 const suffix=' · 업스케일링 · '+stamp;
 const prior=original.title??'PNG '+original.officialRequestId.slice(-10);
 return [...prior].slice(0,120-[...suffix].length).join('').trimEnd()+suffix;
}
export const sequenceKey='cinematic_sequence_render',sequenceTaskType='cinematic.sequence.generate.render';
const backgroundUpscaleType='background.animation.upscale',backgroundUpscaleSchema='ngs.background-animation-upscale.v1',backgroundUpscaleKey='background_animation_upscale';
const upscaleType='cinematic.sequence.upscale',upscaleSchema='ngs.cinematic-sequence-upscale.v1',upscaleKey='cinematic_sequence_upscale';
const upscaleInputKeys=['sequenceId','sourceSha256','expectedRevision','playback'];
const sequencePath='/v1/cinematics/ownership/workflow-sequence',sequenceCapability='workflow.cinematic-sequence-write.v1';
const projectId='binari',workerType='animation';
const oid=/^request\.official\.[a-f0-9]{64}$/u,digest=/^[a-f0-9]{64}$/u;
const hash=v=>typeof v==='string'&&v.length===64&&digest.test(v);
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const require=(ok,code='CINEMATIC_SEQUENCE_CLAIM_BINDING')=>{if(!ok)throw Error(code);};
const failureCode=e=>typeof e?.message==='string'&&/^[A-Z0-9_]{1,100}$/u.test(e.message)?e.message:'CINEMATIC_SEQUENCE_UNCONFIRMED';
const n=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b;
const grid=v=>Number.isSafeInteger(v)&&v>=128&&v<=512&&v%32===0;
function curve(list,duration,keys,values){
 return Array.isArray(list)&&list.length>=1&&list.length<=128&&Array.from(list).every((k,i)=>
  exact(k,['frame',...keys])&&Number.isSafeInteger(k.frame)&&k.frame<duration&&
  (i===0?k.frame===0:k.frame>list[i-1].frame)&&values(k));
}
export function validSequencePlayback(v){
 return exact(v,['durationFrames','speedCurve','cameraCurve'])&&Number.isSafeInteger(v.durationFrames)&&n(v.durationFrames,1,1440)&&
  curve(v.speedCurve,v.durationFrames,['rate'],k=>n(k.rate,0,4))&&
  curve(v.cameraCurve,v.durationFrames,['zoom','x','y'],k=>n(k.zoom,1,3)&&n(k.x,0,1)&&n(k.y,0,1));
}
const backgroundType='background.animation.workflow',backgroundSchema='ngs.background-animation-workflow.v1';
const backgroundKeys={normal:'background_animation_normal',cinematic:'background_animation_cinematic',pixel:'background_animation_pixel',spiritual:'background_animation_spiritual'};
const backgroundStageSchema='ngs.background-animation-workflow.v2';
const splitStageSchema='ngs.background-animation-workflow.v4';
const spiritualStageSchema='ngs.background-animation-workflow.v3';
const sequenceOperations={wan:'media.animation.render',upscale:'media.frames.upscale',pixel_correct:'media.frames.pixel-correct',publish:'media.sequence.publish'};
const phases={normal:['wan','upscale','publish'],cinematic:['wan','upscale','publish'],pixel:['wan','upscale','pixel_correct','publish'],spiritual:['wan','upscale','publish']};
const stagedKeys=Object.entries(phases).flatMap(([v,steps])=>steps.map(stage=>backgroundKeys[v]+'_'+stage));
const links=`(t.depends_on_task_id IS NULL OR EXISTS (SELECT 1 FROM workflow_tasks p
 WHERE p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id AND p.status='completed' AND p.result_ref IS NOT NULL))`;
const scope=`r.state='planned' AND r.reason IS NULL AND r.project_id=?
 AND t.worker_type=? AND t.result_ref IS NULL AND ${links}`+
 ` AND ((r.request_type=? AND r.schema_version IN (?,?,?,?) AND t.task_type=? AND t.task_key=? AND t.depends_on_task_id IS NULL)
  OR (r.request_type=? AND r.schema_version=? AND t.task_type=? AND t.task_key IN (?,?) AND t.depends_on_task_id IS NULL)
  OR (r.request_type=? AND r.schema_version IN (?,?,?) AND t.task_key IN (${stagedKeys.map(()=>'?').join(',')}))
  OR (r.request_type=? AND r.schema_version=? AND t.task_type=? AND t.task_key=? AND t.depends_on_task_id IS NULL)
  OR (r.request_type=? AND r.schema_version=? AND t.task_type=? AND t.task_key=? AND t.depends_on_task_id IS NULL))`;
const args=[projectId,workerType,sequenceType,sequenceSchema,...namedSchemas,sequenceTaskType,sequenceKey,
 backgroundType,backgroundSchema,backgroundType,backgroundKeys.cinematic,backgroundKeys.pixel,backgroundType,backgroundStageSchema,spiritualStageSchema,splitStageSchema,...stagedKeys,upscaleType,upscaleSchema,upscaleType,upscaleKey,backgroundUpscaleType,backgroundUpscaleSchema,backgroundUpscaleType,backgroundUpscaleKey];
const taskIdFor=(id,key)=>'workflow.task.'+sha(canonical([id,key]));
const refFor=id=>projectId+'/cinematics/sequences/'+id+'/manifest.json';
const inputKeys=['sourceSha256','motionPrompt','playback'];
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const value=fn();db.exec('COMMIT');return value;}
 catch(e){db.exec('ROLLBACK');throw e;}
}

const upscaleScope="(r.request_type IN (?,?) OR t.task_type='media.frames.upscale')";
const finishScope="(t.task_type IN ('media.frames.pixel-correct','media.sequence.publish'))";
const renderScope="(r.request_type<>? OR t.task_type='media.animation.render')";
const roleAllowed=(row,lane)=>lane==='all'||{
 upscale:row.task_type==='media.frames.upscale'||[upscaleType,backgroundUpscaleType].includes(row.request_type),
 finish:['media.frames.pixel-correct','media.sequence.publish'].includes(row.task_type),
 render:row.request_type!==backgroundType?![upscaleType,backgroundUpscaleType].includes(row.request_type):row.task_type==='media.animation.render',
}[lane]===true;
export function chooseCinematicSequence(dbPath,{allowUpscale=false,lane='all'}={}){
 require(['all','upscale','render','finish'].includes(lane),'CINEMATIC_SEQUENCE_LANE');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,r.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id) WHERE ${scope} AND (?=1 OR r.request_type NOT IN (?,?)) AND (?='all' OR ?='upscale' AND ${upscaleScope} OR ?='finish' AND ${finishScope} OR ?='render' AND ${renderScope} AND NOT ${upscaleScope}) AND ${workflowTaskEligibleSql(db, 't')}
   ORDER BY r.registered_at,r.official_request_id,t.task_id LIMIT 1`).get(...args,Number(allowUpscale),upscaleType,backgroundUpscaleType,lane,lane,upscaleType,backgroundUpscaleType,lane,lane,backgroundType,upscaleType,backgroundUpscaleType)??null;
 }finally{db.close();}
}
function candidate(db,t,stamp){
 const running=stamp!==undefined;
 const row=db.prepare(`SELECT t.*,r.payload,r.payload_sha256,r.registered_at,r.request_type,r.schema_version
  FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id) WHERE ${scope}
  AND t.task_id=? AND t.official_request_id=? AND ${running?"t.status='running' AND t.updated_at=?":workflowTaskEligibleSql(db, 't')}`)
  .get(...args,t.taskId,t.officialRequestId,...(running?[stamp]:[]));
 if(!row)return null;
 const p=JSON.parse(row.payload);
 if([upscaleType,backgroundUpscaleType].includes(row.request_type)){
  const backgroundDerivative=row.request_type===backgroundUpscaleType;
  require(exact(p,['schemaVersion','projectId',...upscaleInputKeys])&&p.schemaVersion===(backgroundDerivative?backgroundUpscaleSchema:upscaleSchema)&&p.projectId===projectId&&
   hash(p.sourceSha256)&&typeof p.sequenceId==='string'&&p.sequenceId.length===81&&oid.test(p.sequenceId)&&p.sequenceId!==t.officialRequestId&&
   Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=0&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&validSequencePlayback(p.playback)&&
   canonical(p)===row.payload&&sha(row.payload)===row.payload_sha256);
  const input=Object.fromEntries(upscaleInputKeys.map(k=>[k,p[k]]));
  require(canonical(input)===row.task_input&&row.task_id===taskIdFor(t.officialRequestId,backgroundDerivative?backgroundUpscaleKey:upscaleKey)&&
    db.prepare('SELECT count(*) AS n FROM workflow_tasks WHERE official_request_id=?').get(t.officialRequestId).n===1);
  return {row,input,resultId:t.officialRequestId,derive:true,backgroundDerivative};
 }
 require(p?.projectId===projectId&&validCutscenePrompt(p.motionPrompt)&&(namedSchemas.includes(p.schemaVersion)?validTitle(p.title):validSequencePlayback(p.playback))&&
  canonical(p)===row.payload&&sha(row.payload)===row.payload_sha256);
 const only=db.prepare('SELECT * FROM workflow_tasks WHERE official_request_id=? LIMIT 8').all(t.officialRequestId);
 if(row.request_type===backgroundType){
  const refs=p.references,variants=Object.keys(refs??{}),spiritual=row.schema_version===spiritualStageSchema,split=row.schema_version===splitStageSchema,staged=split||spiritual||row.schema_version===backgroundStageSchema;
  require(exact(p,['schemaVersion','projectId','backgroundSha256','references','motionPrompt','playback'])&&p.schemaVersion===row.schema_version&&
   hash(p.backgroundSha256)&&variants.length>=1&&variants.length<=2&&exact(refs,variants)&&
   (split?variants.length===1&&nativeBackgroundPlayback(p.playback)&&variants.every(v=>v==='normal'||v==='spiritual'):variants.every(v=>v==='pixel'||v===(spiritual?'spiritual':'cinematic')))&&variants.every(v=>hash(refs[v]))&&new Set(Object.values(refs)).size===variants.length&&
   only.length===variants.reduce((count,v)=>count+(staged?phases[v].length:1),0));
  let selected;
  for(const variant of variants){
   const base=backgroundKeys[variant],input={sourceSha256:refs[variant],motionPrompt:p.motionPrompt,playback:p.playback};
   const group={requestId:t.officialRequestId,variant,backgroundSha256:p.backgroundSha256};
   let prior=null,priorPhase;const ancestors=[];
   for(const phase of staged?phases[variant]:[null]){
    const key=phase?base+'_'+phase:base,id=taskIdFor(t.officialRequestId,key);
    const entry=only.find(x=>x.task_id===id);
    require(entry?.task_key===key&&entry.task_type===(phase?sequenceOperations[phase]:backgroundType)&&entry.worker_type===workerType&&
     entry.depends_on_task_id===(prior?.task_id??null)&&
     entry.task_input===canonical({...input,variant,backgroundSha256:p.backgroundSha256,...(phase?{stage:phase}:{})}));
    if(id===t.taskId){
     require(ancestors.every(x=>x.status==='completed'&&/^background\.transient\.[a-f0-9]{64}$/u.test(x.result_ref??'')));
     selected={input,row,group,phase,resultId:'request.official.'+sha(canonical([t.officialRequestId,base])),
      ...(prior?{prior:{taskId:prior.task_id,stage:priorPhase,expectedRef:prior.result_ref}}:{})};
    }
    prior=entry;priorPhase=phase;ancestors.push(entry);
   }
  }
  require(selected);return selected;
 }
 const named=namedSchemas.includes(p.schemaVersion),custom=p.schemaVersion===settingsSchema,seeded=Object.hasOwn(p,'seed');
 require(!seeded||custom&&Number.isSafeInteger(p.seed)&&p.seed>=0&&p.seed<2**48);
 require(exact(p,['schemaVersion','projectId',...(named?['sourceSha256','motionPrompt','title',...(custom?['fps','steps','frameCount',...(seeded?['seed']:[])]:[])]:inputKeys)])&&
   (named||p.schemaVersion===sequenceSchema)&&p.schemaVersion===row.schema_version&&hash(p.sourceSha256));
 const input={sourceSha256:p.sourceSha256,motionPrompt:p.motionPrompt,playback:named?nativePlayback(p.schemaVersion):p.playback,...(named?{title:p.title}:{})};
 if(custom){
  require(validSettings(p));
  if(seeded)input.seed=p.seed;
  Object.assign(input,{fps:p.fps,steps:p.steps,frameCount:p.frameCount,playback:{...input.playback,durationFrames:p.frameCount}});
 }
 require(canonical(input)===row.task_input&&only.length===1&&only[0].task_id===taskIdFor(t.officialRequestId,sequenceKey));
 return {input,row,resultId:t.officialRequestId};
}

function claimSequence(db,t,lane){
 require(typeof t?.officialRequestId==='string'&&t.officialRequestId.length===81&&oid.test(t.officialRequestId)&&[upscaleKey,backgroundUpscaleKey,sequenceKey,...Object.values(backgroundKeys),...stagedKeys].some(key=>t.taskId===taskIdFor(t.officialRequestId,key)));
 return tx(db,()=>{
  const found=candidate(db,t);
  if(!found||!roleAllowed(found.row,lane))return null;
  const {row}=found;
  const claimStamp=Math.max(Date.now(),row.updated_at+1);
  require(Number.isSafeInteger(claimStamp)&&claimStamp<Number.MAX_SAFE_INTEGER&&Number.isSafeInteger(row.registered_at)&&
   row.registered_at>=0&&row.registered_at<=claimStamp);
  require(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
   WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(claimStamp,t.taskId,t.officialRequestId,row.updated_at).changes===1);
  return {...found,claim:{taskId:t.taskId,officialRequestId:t.officialRequestId,projectId,payloadSha256:row.payload_sha256,claimStamp}};
 });
}

export const cinematicSequencePorts=local=>({
 async ready(signal){
  const v=await local(sequencePath,{signal,maxJsonBytes:4096});
  return exact(v,['enabled','schemaVersion'])&&v.enabled===true&&v.schemaVersion===sequenceCapability;
 },
 async readyUpscale(signal){
  try{
   const v=await local(sequencePath+'/upscale',{signal,maxJsonBytes:4096,timeout:3000});
   return exact(v,['enabled','schemaVersion'])&&v.enabled===true&&v.schemaVersion==='workflow.cinematic-sequence-upscale.v1';
  }catch{return false;}
 },
 inputFrame:(claim,index,signal)=>local(sequencePath+'/upscale-input-frame',{body:{claim,index},signal,maxJsonBytes:24*1024*1024,timeout:40_000}),
 read:(claim,signal)=>local(sequencePath+'/read',{body:{claim},signal,maxJsonBytes:64*1024}),
 asset:(claim,signal)=>local(sequencePath+'/asset',{body:{claim},signal,binary:true,maxBinaryBytes:backgroundQhdBytes}),
 stage:(claim,frame)=>local(sequencePath+'/frame',{body:{claim,frame},timeout:40_000,maxJsonBytes:4096}),
 publish:(claim,manifest)=>local(sequencePath,{body:{claim,manifest},timeout:40_000,maxJsonBytes:4096}),
});

async function sameClaimPublication(attempt,{current,signal}){
 try{return await attempt();}
 catch(e){
  // The exact same claim and bytes are idempotent. Recheck the fence and
  // retry at most once in-process on uncertain transport/server errors.
  const knownRefusal=typeof e?.message==='string'&&/^ANIMATION_PDS_HTTP_4(?!08|29)\d\d$/u.test(e.message);
  if(knownRefusal)throw e;
  signal.throwIfAborted();current();
  return await attempt();
 }
}
const compactPlayback=p=>p.durationFrames===84&&p.speedCurve.length===1&&p.speedCurve[0].rate===1/6;
const nativeBackgroundFps=16;
function nativeBackgroundPlayback(p){
 return p.durationFrames===WAN_I2V_SHORT_LENGTH&&p.speedCurve.length===1&&p.speedCurve[0].rate===1&&
  p.cameraCurve.length===1&&p.cameraCurve[0].zoom===1&&p.cameraCurve[0].x===.5&&p.cameraCurve[0].y===.5;
}
export function sampleCompactAnimation(output){
 require(output?.frames.length===WAN_I2V_SHORT_LENGTH,'CINEMATIC_SEQUENCE_COMPACT_INPUT');
 return {...output,frames:output.frames.slice(0,16).filter((_,i)=>i%2===0)};
}
function nativeManifest(output,id,input,upscale,frameCount=WAN_I2V_LENGTH,backgroundDerivative=false,expectedFps){
 const qhd=Boolean(upscale?.finalGeometry);
 const fps=expectedFps??(frameCount===WAN_CINEMATIC_LENGTH?WAN_CINEMATIC_FPS:WAN_I2V_FPS);
 const outputGrid=upscale?n=>grid(n*(upscale.pixelCorrection?.downscale??1)/backgroundUpscaleScale):grid;
 const budget=upscale?backgroundUpscaleMaxBytes:maxBundleBytes;
 require(exact(output,['frames','width','height','fps'])&&output.fps===fps&&(backgroundDerivative?output.width<=5120&&output.width*9===output.height*16:qhd?(frameCount===8&&fps===WAN_I2V_FPS||frameCount===WAN_I2V_SHORT_LENGTH&&fps===nativeBackgroundFps&&nativeBackgroundPlayback(input.playback))&&isBackgroundQhd(output.width,output.height):outputGrid(output.width)&&outputGrid(output.height))&&
  Array.isArray(output.frames)&&output.frames.length===frameCount,'CINEMATIC_SEQUENCE_RENDER_SHAPE');
 let total=0;
 const frames=Array.from(output.frames,(buffer,index)=>{
  const shape=png(buffer,qhd||backgroundDerivative?backgroundQhdBytes:maxFrameBytes,{rgb:true,largeBackground:backgroundDerivative});total+=buffer.length;
  require(shape.width===output.width&&shape.height===output.height&&total<=budget,'CINEMATIC_SEQUENCE_FRAME_SHAPE');
  return {index,sha256:sha(buffer),bytes:buffer.length};
 });
 return {schemaVersion:'ngs.cinematic-sequence-result.v1',projectId,officialRequestId:id,sourceSha256:input.sourceSha256,
  width:output.width,height:output.height,masterFps:fps,frameCount:frames.length,frames,playback:input.playback,...(input.title===undefined?{}:{title:input.title}),...(input.seed===undefined?{}:{generation:{motionPrompt:input.motionPrompt,seed:input.seed,steps:input.steps}}),...(upscale?{upscale}:{})};
}

/** The resident owns both models. Only a verified final passes to publication. */
export async function executeCinematicSequence(db,t,signal,{ports,runI2V,runUpscale,probeUpscale,runPixelCorrection,checkpointRoot,lane='all',runQhdResize=resizeBackgroundQhd,
 makeDir=()=>mkdtemp(join(tmpdir(),'workflow-cinematic-sequence-')),cleanup=dir=>rm(dir,{recursive:true,force:true})}){
 if(signal.aborted)return {state:'stale',taskId:t.taskId};
 const found=claimSequence(db,t,lane);
 if(!found)return {state:'stale',taskId:t.taskId};
 const {claim,input,row,resultId,group,phase,prior,derive,backgroundDerivative}=found;
 const current=()=>{
  const next=candidate(db,t,claim.claimStamp);
  require(next&&canonical(next.prior??null)===canonical(prior??null)&&['payload','task_input','payload_sha256','registered_at'].every(k=>row[k]===next.row[k]),'CINEMATIC_SEQUENCE_CLAIM_CHANGED');
 };
 const commit=expected=>tx(db,()=>{
  current();
  require(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
   WHERE task_id=? AND official_request_id=? AND status='running' AND result_ref IS NULL AND updated_at=?`)
   .run(expected,Math.max(Date.now(),claim.claimStamp+1),t.taskId,t.officialRequestId,claim.claimStamp).changes===1,'CINEMATIC_SEQUENCE_COMPLETION_CHANGED');
 });
 const short=!!phase&&compactPlayback(input.playback);
 const nativeLoop=!!phase&&[spiritualStageSchema,splitStageSchema].includes(row.schema_version)&&nativeBackgroundPlayback(input.playback);
 const frameCount=short?8:nativeLoop?WAN_I2V_SHORT_LENGTH:WAN_I2V_LENGTH;
 const stagedFps=nativeLoop?nativeBackgroundFps:WAN_I2V_FPS;
 const stagedManifest=(output,upscale)=>nativeManifest(output,resultId,input,upscale,frameCount,false,stagedFps);
 const store=phase&&checkpointRoot?sequenceCheckpoints(checkpointRoot):null;
 const bind=phase?{requestId:t.officialRequestId,variant:group.variant,payloadSha256:claim.payloadSha256}:null;
 const releasePrevious=async()=>{if(store&&prior)try{await store.release({...bind,stage:prior.stage});}catch{return false;}return true;};
 let dir,result,stage='read',unknownStop=false,written=false;
 try{
  const r=await ports.read(claim,signal);
  if(!derive)require(exact(r,[...inputKeys,...(input.title===undefined?[]:['title']),...(input.frameCount===undefined?[]:['fps','steps','frameCount']),...(input.seed===undefined?[]:['seed'])])&&canonical(r)===canonical(input),'CINEMATIC_SEQUENCE_SOURCE_BINDING');
  let output,manifest;
  if(derive){
   const source=r?.original, nativeDerivative=backgroundDerivative&&nativeBackgroundPlayback(input.playback);
   const derivativeFrames=nativeDerivative?WAN_I2V_SHORT_LENGTH:compactPlayback(input.playback)?8:WAN_I2V_LENGTH;
   const expectedDerivativeFps=nativeDerivative?nativeBackgroundFps:WAN_I2V_FPS;
   const nativeSource=backgroundDerivative?source?.masterFps===expectedDerivativeFps&&source?.frameCount===derivativeFrames:
    [16,24].includes(source?.masterFps)&&Number.isInteger(source?.frameCount)&&source.frameCount>=17&&source.frameCount<=81&&(source.frameCount-1)%4===0;
   require(exact(r,['input','original'])&&canonical(r.input)===canonical(input)&&
    source?.schemaVersion==='ngs.cinematic-sequence-result.v1'&&(backgroundDerivative?source.group&&!source.upscale?.sourceSequenceId:!source.group&&!source.upscale)&&
    source.officialRequestId===input.sequenceId&&source.sourceSha256===input.sourceSha256&&
    nativeSource&&source.frames?.length===source.frameCount&&
    (backgroundDerivative?source.width*9===source.height*16&&source.width<=2560:grid(source.width)&&grid(source.height)),'CINEMATIC_UPSCALE_SOURCE');
   const sourceFrameLimit=backgroundDerivative?backgroundQhdBytes:maxFrameBytes;
   require(typeof runUpscale==='function','CINEMATIC_UPSCALE_MODEL_UNAVAILABLE');
   stage='upscale_preflight';if(probeUpscale)await probeUpscale();
   stage='read_frames';
   const frames=[];let total=0;
   for(const [index,meta] of source.frames.entries()){
    signal.throwIfAborted();
    const f=await ports.inputFrame(claim,index,signal);
    require(exact(f,['index','bytes','sha256','base64'])&&meta.index===index&&f.index===index&&f.bytes===meta.bytes&&
     hash(f.sha256)&&f.sha256===meta.sha256&&typeof f.base64==='string'&&f.base64.length<=4*Math.ceil(sourceFrameLimit/3),'CINEMATIC_UPSCALE_FRAME_RECEIPT');
    const bytes=Buffer.from(f.base64,'base64'),shape=png(bytes,sourceFrameLimit,{rgb:true});
    total+=bytes.length;
    require(bytes.length===meta.bytes&&sha(bytes)===meta.sha256&&shape.width===source.width&&shape.height===source.height&&
     total<=(backgroundDerivative?backgroundUpscaleMaxBytes:maxBundleBytes),'CINEMATIC_UPSCALE_FRAME_INTEGRITY');
    frames.push(bytes);
   }
   signal.throwIfAborted();tx(db,current);dir=await makeDir();
   stage='upscale';
   try{output=await runUpscale({dir,output:{frames,width:source.width,height:source.height,fps:source.masterFps},signal,...(backgroundDerivative?{backgroundDerivative:true}:{})});}
   catch(e){unknownStop=e?.rendererJoined!==true;throw e;}
   stage='validate_upscale';
   require(output?.width===source.width*2&&output?.height===source.height*2,'CINEMATIC_UPSCALE_OUTPUT_GEOMETRY');
   const upscale={model:backgroundUpscaleModel,scale:2,sourceWidth:source.width,sourceHeight:source.height,sourceSequenceId:input.sequenceId};
   manifest=backgroundDerivative?{...nativeManifest(output,resultId,input,upscale,source.frameCount,true,source.masterFps),group:{...source.group,requestId:resultId}}:
    nativeManifest(output,resultId,{...input,title:cinematicUpscaleTitle(source)},upscale,source.frameCount,false,source.masterFps);
  }else{
  const pinned=async()=>{
   const source=await ports.asset(claim,signal),shape=png(source,backgroundQhdBytes);
   require(source.length<=maxImageBytes||isBackgroundQhd(shape.width,shape.height),"CINEMATIC_SEQUENCE_SOURCE_BYTES");
   require(sha(source)===input.sourceSha256,'CINEMATIC_SEQUENCE_SOURCE_BYTES');return source;
  };
  if(phase){
   require(store,'SEQUENCE_CHECKPOINT_UNAVAILABLE');
   const own={...bind,taskId:t.taskId,stage:phase};
   const recorded=phase==='publish'?null:await store.read({...own,optional:true});
   if(recorded){
    manifest=stagedManifest(recorded.output,recorded.manifest.upscale);
    require(canonical(manifest)===canonical(recorded.manifest),'SEQUENCE_CHECKPOINT_BINDING');
    await retrySqliteBusy(()=>commit(recorded.reference),t.taskId);const released=await releasePrevious();
    return {state:'completed',taskId:t.taskId,resultRef:recorded.reference,frameCount:manifest.frameCount,...(released?{}:{cleanup:'pending'})};
   }
   const prev=prior?await store.read({...bind,...prior}):null;
   if(prev)require(canonical(stagedManifest(prev.output,prev.manifest.upscale))===canonical(prev.manifest),'SEQUENCE_CHECKPOINT_BINDING');
   signal.throwIfAborted();tx(db,current);
   if(phase==='wan'||phase==='upscale'||phase==='pixel_correct')dir=await makeDir();
   if(phase==='wan'){
    stage='render';
    const source=await pinned();
    if(nativeLoop){
     const shape=png(source,backgroundQhdBytes);
     require(isBackgroundQhd(shape.width,shape.height),'BACKGROUND_ANIMATION_16_9_REQUIRED');
    }
    try{output=await runI2V({dir,source,motionPrompt:input.motionPrompt,signal,
     ...(short||nativeLoop?{length:WAN_I2V_SHORT_LENGTH}:{}),...(nativeLoop?{fps:nativeBackgroundFps}:{})});}
    catch(e){unknownStop=e?.rendererJoined!==true;throw e;}
    if(short){
     nativeManifest(output,resultId,input,undefined,WAN_I2V_SHORT_LENGTH);
     output=sampleCompactAnimation(output);
    }
    manifest=stagedManifest(output);
   }else if(phase==='upscale'){
    stage='upscale';
    require(typeof runUpscale==='function','BACKGROUND_SEEDVR2_UNAVAILABLE');
    if(probeUpscale)await probeUpscale();
    const upscale={model:backgroundUpscaleModel,scale:backgroundUpscaleScale,sourceWidth:prev.output.width,sourceHeight:prev.output.height};
    try{output=await runUpscale({dir,output:prev.output,signal});}
    catch(e){unknownStop=e?.rendererJoined!==true;throw e;}
    stage='validate_upscale';
    require(output?.width===upscale.sourceWidth*2&&output?.height===upscale.sourceHeight*2,'BACKGROUND_SEEDVR2_OUTPUT_SHAPE');
    manifest=stagedManifest(output,upscale);
   }else if(phase==='pixel_correct'){
    stage='pixel_correction';
    require(typeof runPixelCorrection==='function'&&prev.manifest.upscale,'BACKGROUND_ANIMATION_PIXEL_UNAVAILABLE');
    const reference=await pinned(),upscaledFramesSha256=sha(canonical(prev.manifest.frames.map(f=>f.sha256)));
    const downscale=short||nativeLoop?2:1;
    output=await runPixelCorrection({dir,reference,output:prev.output,signal,downscale});
    require(output?.width===prev.output.width/downscale&&output?.height===prev.output.height/downscale,'BACKGROUND_ANIMATION_PIXEL_FRAME_SHAPE');
    manifest=stagedManifest(output,{...prev.manifest.upscale,pixelCorrection:{method:backgroundAnimationPixelMethod,upscaledFramesSha256,
     ...(short||nativeLoop?{downscale}:{})}});
   }else{
    stage='verify_publish_input';output=prev.output;manifest={...prev.manifest,group};
    require(manifest.upscale&&(group.variant!=='pixel'||manifest.upscale.pixelCorrection),'CINEMATIC_SEQUENCE_PUBLICATION_INPUT');
    if([spiritualStageSchema,splitStageSchema].includes(row.schema_version))require(output.width*9===output.height*16,'BACKGROUND_ANIMATION_16_9_REQUIRED');
    if((short||nativeLoop)&&manifest.upscale.sourceWidth===backgroundQhdWan.width&&manifest.upscale.sourceHeight===backgroundQhdWan.height){
     stage='finalize_qhd';
     const frames=[];
     for(const frame of output.frames){
      signal.throwIfAborted();
      frames.push(await runQhdResize(frame,{pixel:group.variant==='pixel',signal}));
     }
     output={...output,width:backgroundQhdProof.width,height:backgroundQhdProof.height,frames};
     manifest={...stagedManifest(output,{...manifest.upscale,finalGeometry:backgroundQhdProof}),group};
    }
   }
   if(phase!=='publish'){
    stage='checkpoint';
    const expected=await store.write({...own,manifest,frames:output.frames,current:()=>tx(db,current),signal});
    await retrySqliteBusy(()=>commit(expected),t.taskId);const released=await releasePrevious();
    result={state:'completed',taskId:t.taskId,resultRef:expected,frameCount:manifest.frameCount,...(released?{}:{cleanup:'pending'})};
    return result;
   }
  }else{
  stage='asset';
  const source=await ports.asset(claim,signal);
  const shape=png(source,group?backgroundQhdBytes:maxImageBytes);
  require(source.length<=maxImageBytes||group&&isBackgroundQhd(shape.width,shape.height),'CINEMATIC_SEQUENCE_SOURCE_BYTES');
  require(sha(source)===input.sourceSha256,'CINEMATIC_SEQUENCE_SOURCE_BYTES');
  if(group){
   stage='upscale_preflight';
   require(typeof runUpscale==='function','BACKGROUND_SEEDVR2_UNAVAILABLE');
   if(probeUpscale)await probeUpscale();
   if(group.variant==='pixel')require(typeof runPixelCorrection==='function','BACKGROUND_ANIMATION_PIXEL_UNAVAILABLE');
  }
  stage='prepare';dir=await makeDir();
  signal.throwIfAborted();tx(db,current);
  stage='render';
  try{output=await runI2V({dir,source,motionPrompt:input.motionPrompt,signal,
   ...(!group?{framing:WAN_I2V_CINEMATIC_FRAMING}:{}),...(input.frameCount!==undefined?{length:input.frameCount,steps:input.steps,fps:input.fps,...(input.seed===undefined?{}:{seed:input.seed})}:row.schema_version===native81Schema?{length:WAN_CINEMATIC_LENGTH}:{})});}
  catch(e){unknownStop=e?.rendererJoined!==true;throw e;}
  stage='validate';
  if(!group)require(output?.width===WAN_I2V_CINEMATIC_SIZE.width&&output?.height===WAN_I2V_CINEMATIC_SIZE.height,
   'CINEMATIC_SEQUENCE_WIDE_SHAPE');
  manifest=nativeManifest(output,resultId,input,undefined,input.frameCount??(row.schema_version===native81Schema?WAN_CINEMATIC_LENGTH:WAN_I2V_LENGTH),false,input.fps);
  if(group){
   const upscale={model:backgroundUpscaleModel,scale:backgroundUpscaleScale,sourceWidth:manifest.width,sourceHeight:manifest.height};
   stage='upscale';
   signal.throwIfAborted();tx(db,current);
   try{output=await runUpscale({dir,output,signal});}
   catch(e){unknownStop=e?.rendererJoined!==true;throw e;}
   stage='validate_upscale';
   require(output?.width===upscale.sourceWidth*upscale.scale&&output?.height===upscale.sourceHeight*upscale.scale,
    'BACKGROUND_SEEDVR2_OUTPUT_SHAPE');
   manifest=nativeManifest(output,resultId,input,upscale);
   if(group.variant==='pixel'){
    stage='pixel_correction';
    signal.throwIfAborted();tx(db,current);
    const upscaledFramesSha256=sha(canonical(manifest.frames.map(frame=>frame.sha256)));
    output=await runPixelCorrection({dir,reference:source,output,signal});
    stage='validate_pixel_correction';
    signal.throwIfAborted();tx(db,current);
    require(output?.width===manifest.width&&output?.height===manifest.height,'BACKGROUND_ANIMATION_PIXEL_FRAME_SHAPE');
    manifest=nativeManifest(output,resultId,input,{...upscale,pixelCorrection:{method:backgroundAnimationPixelMethod,upscaledFramesSha256}});
   }
   manifest.group=group;
  }
  }
  }
  const uploadSignal=AbortSignal.any([signal,AbortSignal.timeout(group||derive?300_000:120_000)]);
  const upload={signal:uploadSignal,current:()=>tx(db,current)};
  for(const frame of manifest.frames){
   uploadSignal.throwIfAborted();upload.current();
   stage='stage_frame';written=true;
   const payload={...frame,base64:output.frames[frame.index].toString('base64')};
   const ack=await (derive?ports.stage(claim,payload):sameClaimPublication(()=>ports.stage(claim,payload),upload));
   require(exact(ack,['ok','index','sha256'])&&ack.ok===true&&ack.index===frame.index&&ack.sha256===frame.sha256,
    'CINEMATIC_SEQUENCE_FRAME_UNCONFIRMED');
  }
  uploadSignal.throwIfAborted();upload.current();
  stage='publish';
  const expected=refFor(resultId);
  const ack=await (derive?ports.publish(claim,manifest):sameClaimPublication(()=>ports.publish(claim,manifest),upload));
  require(exact(ack,['ok','resultRef'])&&ack.ok===true&&ack.resultRef===expected,'CINEMATIC_SEQUENCE_PUBLICATION_UNCONFIRMED');
  if(derive)return result={state:'handed_off',taskId:t.taskId,resultRef:expected,frameCount:manifest.frameCount};
  stage='commit';
  await retrySqliteBusy(()=>commit(expected),t.taskId);const released=await releasePrevious();
  result={state:'completed',taskId:t.taskId,resultRef:expected,frameCount:manifest.frameCount,...(released?{}:{cleanup:'pending'})};
 }catch(e){
  let failed=false;
  // A stage/commit attempt can have side effects without an ACK. Preserve
  // the running claim, rather than automatically rerender a second sequence.
  if(!unknownStop&&!written){
   try{failed=tx(db,()=>{current();return markWorkflowTaskFailed(db,{...claim,workerType});});}catch{}
  }
  result={state:failed?'failed':'requires_reconciliation',taskId:t.taskId,stage,code:failureCode(e),
   ...(['render','upscale'].includes(stage)?{rendererStop:unknownStop?'unknown':'confirmed'}:{})};
 }finally{
  if(dir&&!unknownStop)try{await cleanup(dir);}catch{result={...result,cleanup:'pending'};}
 }
 return result;
}
