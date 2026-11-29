import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fixedMotionHttp,DefinitePresetWriteRejection} from './preset-video-ports.mjs';
import {retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';

const workerType='postprocess', route='/v1/audio/ownership/workflow-effect/trim';
const key='audio_effect_trim', type='audio.effect.trim', parentKey='audio_effect_generate', parentType='audio.effect.generate';
const schema='ngs.audio-effect-generate.v1', profile='{"profile":"edge-silence-v1"}';
const sha=s=>createHash('sha256').update(s).digest('hex');
const task=(id,k)=>'workflow.task.'+sha(JSON.stringify([id,k]));
const need=(ok,error='AUDIO_EFFECT_TRIM_CONTRACT_INVALID')=>{if(!ok)throw Error(error);};
const max=4*1024*1024, maxJson=Math.ceil(max/3)*4+8192;
const hashes=/^[a-f0-9]{64}$/u;

export function trimEffectWav(raw){
 need(Buffer.isBuffer(raw)&&raw.length>=46&&raw.length<=max&&raw.toString('ascii',0,4)==='RIFF'&&
  raw.readUInt32LE(4)===raw.length-8&&raw.toString('ascii',8,16)==='WAVEfmt '&&raw.readUInt32LE(16)===16&&
  raw.readUInt16LE(20)===1&&raw.toString('ascii',36,40)==='data'&&raw.readUInt32LE(40)===raw.length-44,'AUDIO_EFFECT_TRIM_WAV_INVALID');
 const channels=raw.readUInt16LE(22),rate=raw.readUInt32LE(24),align=raw.readUInt16LE(32),size=raw.length-44;
 need([1,2].includes(channels)&&rate>=8000&&rate<=96000&&align===channels*2&&raw.readUInt16LE(34)===16&&
  raw.readUInt32LE(28)===rate*align&&size%align===0,'AUDIO_EFFECT_TRIM_WAV_INVALID');
 const frameCount=size/align;
 const audible=i=>{
  for(let c=0;c<channels;c++)if(Math.abs(raw.readInt16LE(44+i*align+c*2))>=58)return true;
  return false;
 };
 let first=0,last=frameCount-1;
 while(first<frameCount&&!audible(first))first++;
 need(first<frameCount,'AUDIO_EFFECT_TRIM_ALL_SILENT');
 while(last>first&&!audible(last))last--;
 // Do not shave tiny edges. At real silent boundaries retain 3 ms of guard.
 const min=Math.ceil(.010*rate),padding=Math.ceil(.003*rate);
 const startFrame=first>=min?first-padding:0;
 const endFrame=frameCount-1-last>=min?last+padding+1:frameCount;
 if(startFrame===0&&endFrame===frameCount)return {wav:raw,startFrame};
 const output=Buffer.concat([raw.subarray(0,44),raw.subarray(44+startFrame*align,44+endFrame*align)]);
 output.writeUInt32LE(output.length-8,4);output.writeUInt32LE(output.length-44,40);
 return {wav:output,startFrame};
}

export function effectTrimPorts({transport=fixedMotionHttp}={}){
 const json=async(suffix,body,signal,timeout,limit,publish=false)=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(
  await transport(route+suffix,{body,signal,timeout,limit,type:'application/json',publish,rejectionCode:'WORKFLOW_AUDIO_REJECTED_BEFORE_WRITE'})));
 return {
  ready:async signal=>{try{const v=await json('',undefined,signal,5000,4096);
   return v.enabled===true&&v.schemaVersion==='workflow.audio-effect-write.v1';}catch{return false;}},
  read:(claim,signal)=>json('/read',{claim},signal,15000,maxJson),
  publish:(body)=>json('',body,undefined,45000,4096,true),
 };
}
const where=`FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
 JOIN workflow_tasks p ON p.task_id=t.depends_on_task_id AND p.official_request_id=t.official_request_id
 WHERE r.request_type=? AND r.schema_version=? AND r.project_id='binari' AND r.state='planned' AND r.reason IS NULL
 AND t.task_type=? AND t.task_key=? AND t.worker_type=? AND t.result_ref IS NULL
 AND p.task_key=? AND p.task_type=? AND p.worker_type='audio' AND p.status='completed' AND p.depends_on_task_id IS NULL`;
const scope=[parentType,schema,type,key,workerType,parentKey,parentType];
export function nextEffectTrim(dbPath){
 assertDatabasePath(dbPath);const db=new DatabaseSync(dbPath,{readOnly:true});
 try{protectSchema(db);return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
 ${where} AND ${workflowTaskEligibleSql(db,'t')} ORDER BY r.registered_at,t.task_id LIMIT 1`).get(...scope)??null;}
 finally{db.close();}
}
const tx=(db,f)=>{db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}};
export async function runEffectTrim({dbPath,officialRequestId,taskId,pds,signal}){
 need(/^request\.official\.[a-f0-9]{64}$/u.test(officialRequestId)&&taskId===task(officialRequestId,key));
 assertDatabasePath(dbPath);const db=new DatabaseSync(dbPath);
 let claim,phase='claim',sent=false;
 try{
  protectSchema(db);db.exec('PRAGMA busy_timeout=5000');
  signal?.throwIfAborted();
  const expected=await retrySqliteBusy(()=>tx(db,()=>{
   const r=db.prepare(`SELECT t.*, r.payload, r.payload_sha256, p.result_ref AS raw_ref ${where}
    AND t.task_id=? AND t.official_request_id=? AND ${workflowTaskEligibleSql(db,'t')}`).get(...scope,taskId,officialRequestId);
   if(!r)return null;
   const prefix='workflow-stage/audio-effect/'+officialRequestId+'/',hash=r.raw_ref?.slice(prefix.length,-4);
   need(r.depends_on_task_id===task(officialRequestId,parentKey)&&r.task_input===profile&&hashes.test(hash??'')&&
    r.raw_ref===prefix+hash+'.wav'&&sha(r.payload)===r.payload_sha256);
   const claimStamp=Math.max(Date.now(),r.updated_at+1);
   const n=db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
     WHERE task_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`).run(claimStamp,taskId,r.updated_at);
   if(n.changes!==1)return null;
   return {hash,claim:{officialRequestId,taskId,projectId:'binari',payloadSha256:r.payload_sha256,claimStamp}};
  }),taskId);
  if(!expected)return {state:'not_claimable',taskId};
  ({claim}=expected);phase='read';
  const a=await pds.read(claim,signal);
  need(a?.mimeType==='audio/wav'&&a.sha256===expected.hash&&Number.isSafeInteger(a.bytes)&&a.bytes>44&&
   a.bytes<=max&&typeof a.base64==='string'&&a.base64.length===Math.ceil(a.bytes/3)*4);
  const raw=Buffer.from(a.base64,'base64');need(raw.length===a.bytes&&sha(raw)===expected.hash,'AUDIO_EFFECT_TRIM_SOURCE_CHANGED');
  phase='trim';const {wav,startFrame}=trimEffectWav(raw);
  signal?.throwIfAborted();
  phase='publish';sent=true;
  const resultRef='canonical-files/binari/audio/effect/'+officialRequestId+'/metadata.json';
  const readState=()=>db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=?').get(taskId);
  let ack;
  try{ack=await pds.publish({claim,sourceSha256:expected.hash,startFrame,
   artifact:{mimeType:'audio/wav',sha256:sha(wav),bytes:wav.length,base64:wav.toString('base64')}});}
  catch(e){if(e instanceof DefinitePresetWriteRejection)throw e;}
  const record=readState();
  if(record?.status==='failed')return {state:'failed',taskId,phase,code:'AUDIO_EFFECT_TRIM_SAVE_FAILED'};
  need(record?.status==='completed'&&record.result_ref===resultRef&&(!ack||ack.ok===true&&ack.resultRef===resultRef),
   'AUDIO_EFFECT_TRIM_SAVE_UNCONFIRMED');
  return {state:'completed',taskId,resultRef,phase};
 }catch(e){
  if(claim&&(!sent||e instanceof DefinitePresetWriteRejection)){
   const changed=await retrySqliteBusy(()=>e.message==='AUDIO_EFFECT_TRIM_ALL_SILENT'?
    db.prepare(`UPDATE workflow_tasks SET status='failed',retry_count=retry_limit,updated_at=?
     WHERE task_id=? AND official_request_id=? AND status='running' AND updated_at=? AND result_ref IS NULL`)
     .run(Math.max(Date.now(),claim.claimStamp+1),taskId,officialRequestId,claim.claimStamp).changes===1:
    markWorkflowTaskFailed(db,{...claim,workerType}),taskId);
   if(changed)return {state:'failed',taskId,phase,code:e.message};
  }
  return {state:sent?'requires_reconciliation':'not_claimable',taskId,phase,code:e.message};
 }finally{db.close();}
}
