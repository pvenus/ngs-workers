import {directionRepairType,directionRepairSchema} from './portrait-eight-contract.mjs';
import {retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {productionType,productionSchema,eightExpansionSchema,sixExpansionSchema,productionGraph,productionRef,spritePortraitStages} from './portrait-production-contract.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const id=(oid,key)=>'workflow.task.'+hash(canonical([oid,key]));
const need=(cond,code='PORTRAIT_PRODUCTION_CONTRACT')=>{if(!cond)throw Error(code);};
const path='/v1/npcs/ownership/workflow-portrait-production';
function wire(url,body,signal){
 return new Promise((resolve,reject)=>{
  const payload=body===undefined?null:Buffer.from(JSON.stringify(body));
  const timeout=AbortSignal.timeout(120000), sig=signal?AbortSignal.any([timeout,signal]):timeout;
  const req=request({hostname:'127.0.0.1',port:8030,path:url,agent:false,method:payload?'POST':'GET',signal:sig,
   headers:payload?{'Content-Type':'application/json','Content-Length':payload.length}:{}},res=>{
   const pieces=[];let n=0;
   if(res.statusCode!==200||!/^application\/json(?:;|$)/u.test(res.headers['content-type']??'')){res.destroy();reject(Error('PORTRAIT_PRODUCTION_PDS_HTTP_'+res.statusCode));return;}
   res.on('data',x=>{n+=x.length;if(n>12*1024*1024){res.destroy();reject(Error('PORTRAIT_PRODUCTION_RESPONSE_LIMIT'));}else pieces.push(x);});
   res.once('error',reject);res.once('aborted',()=>reject(Error('PORTRAIT_PRODUCTION_TRANSPORT')));
   res.once('end',()=>{try{resolve(JSON.parse(Buffer.concat(pieces)));}catch(e){reject(e);}});
  });
  req.once('error',reject);req.end(payload);
 });
}
export function productionPorts(transport=wire){
 return {
  async ready(signal){try{const c=await transport(path,undefined,signal);return exact(c,['enabled','schemaVersion'])&&c.enabled===true&&c.schemaVersion==='workflow.npc-portrait-production.v1';}catch{return false;}},
  read:(claim,signal)=>transport(path+'/read',{claim},signal),
  publish:(claim,artifact)=>transport(path,{claim,artifact}),
 };
}
export function dimensions(b){
 need(Buffer.isBuffer(b)&&b.length>=57&&b.length<=8*1024*1024&&b.subarray(0,16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452','hex')));
 const width=b.readUInt32BE(16),height=b.readUInt32BE(20);
 need(width>0&&height>0&&width<=4096&&height<=4096&&width*height<=8388608);
 return [width,height];
}
const tracks=db=>db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='portrait_read_owner_pid');
const validLane=lane=>['image','postprocess'].includes(lane);
export function recoverProductionReads(dbPath,lane,alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}){
 need(validLane(lane));
 assertDatabasePath(dbPath);const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA busy_timeout=1000');protectSchema(db);if(!tracks(db))return 0;
  const rows=db.prepare(`SELECT task_id,updated_at,portrait_read_owner_pid AS pid FROM workflow_tasks
   WHERE worker_type=? AND task_type=? AND status='running' AND result_ref IS NULL AND save_started_at IS NULL
    AND portrait_read_owner_pid IS NOT NULL ORDER BY updated_at LIMIT 16`).all(lane,productionType);
  let changed=0;
  for(const r of rows)if(Number.isSafeInteger(r.pid)&&r.pid>0&&r.pid!==process.pid&&!alive(r.pid)){
   changed+=db.prepare(`UPDATE workflow_tasks SET status='failed',updated_at=?,portrait_read_owner_pid=NULL
     WHERE task_id=? AND status='running' AND updated_at=? AND result_ref IS NULL AND save_started_at IS NULL AND portrait_read_owner_pid=?`)
    .run(Math.max(Date.now(),r.updated_at+1),r.task_id,r.updated_at,r.pid).changes;
  }
  return changed;
 }finally{db.close();}
}
export function nextProduction(dbPath,lane){
 need(validLane(lane));
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND ((r.request_type='npc.portrait.add' AND r.schema_version=?) OR (r.request_type='npc.portrait.eight-way' AND r.schema_version IN (?,?)) OR (r.request_type=? AND r.schema_version=?))
     AND t.task_type=? AND t.worker_type=? AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}
   ORDER BY r.registered_at,t.official_request_id,t.task_key LIMIT 1`).get(productionSchema,eightExpansionSchema,sixExpansionSchema,directionRepairType,directionRepairSchema,productionType,lane)??null;
 }finally{db.close();}
}
const finishFail=(db,claim,lane)=>db.prepare(`UPDATE workflow_tasks SET status='failed',updated_at=?${tracks(db)?',portrait_read_owner_pid=NULL':''}
 WHERE task_id=? AND official_request_id=? AND worker_type=? AND status='running' AND updated_at=?
 AND result_ref IS NULL AND save_started_at IS NULL`).run(Math.max(Date.now(),claim.claimStamp+1),claim.taskId,claim.officialRequestId,lane,claim.claimStamp).changes===1;
export async function runProduction({dbPath,taskId,officialRequestId,lane,pds,render,signal}){
 need(validLane(lane)&&/^request\.official\.[a-f0-9]{64}$/u.test(officialRequestId)&&/^workflow\.task\.[a-f0-9]{64}$/u.test(taskId));
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 let claim,phase='claim';
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  db.exec('BEGIN IMMEDIATE');let target;
  try{
   const r=db.prepare(`SELECT t.*,r.payload,r.payload_sha256,r.project_id FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    WHERE t.task_id=? AND t.official_request_id=? AND r.state='planned' AND r.reason IS NULL AND ((r.request_type='npc.portrait.add' AND r.schema_version=?) OR (r.request_type='npc.portrait.eight-way' AND r.schema_version IN (?,?)) OR (r.request_type=? AND r.schema_version=?)) AND t.task_type=? AND t.worker_type=? AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`)
    .get(taskId,officialRequestId,productionSchema,eightExpansionSchema,sixExpansionSchema,directionRepairType,directionRepairSchema,productionType,lane);
   if(!r){db.exec('COMMIT');return {state:'not_claimable',taskId};}
   const p=JSON.parse(r.payload);
   need([productionSchema,eightExpansionSchema,sixExpansionSchema,directionRepairSchema].includes(p.schemaVersion)&&p.projectId==='binari'&&r.project_id==='binari'&&canonical(p)===r.payload&&hash(r.payload)===r.payload_sha256);
   target=productionGraph(p).find(x=>x.key===r.task_key);
   need(target&&target.workerType===lane&&taskId===id(officialRequestId,target.key)&&r.task_input===canonical(target.input)&&r.depends_on_task_id===(target.depends===null?null:id(officialRequestId,target.depends)));
   const stamp=Math.max(Date.now(),r.updated_at+1),tracking=tracks(db);
   need(Number.isSafeInteger(stamp)&&db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${tracking?',portrait_read_owner_pid=?':''}
      WHERE task_id=? AND updated_at=? AND ${workflowTaskEligibleSql(db)}`).run(stamp,...(tracking?[process.pid]:[]),taskId,r.updated_at).changes===1);
   db.exec('COMMIT');claim={taskId,officialRequestId,claimStamp:stamp,projectId:'binari',payloadSha256:r.payload_sha256};
  }catch(e){db.exec('ROLLBACK');throw e;}
  phase='read';const input=target.input,b=await pds.read(claim,signal);
  need(exact(b,[...Object.keys(input),'basis','character','reference','width','height'])&&
   canonical(Object.fromEntries(Object.keys(input).map(k=>[k,b[k]])))===canonical(input)&&
   /^[a-f0-9]{64}$/u.test(b.basis)&&exact(b.reference,['assetId','sha256','base64'])&&
   b.reference.assetId===b.reference.sha256+'.png'&&typeof b.reference.base64==='string'&&b.reference.base64.length<=Math.ceil(8*1024*1024/3)*4&&
   [b.width,b.height].every(x=>Number.isSafeInteger(x)&&x>0&&x<=4096));
  const sprite=spritePortraitStages.includes(input.stage);
  const reference=Buffer.from(b.reference.base64,'base64');
  const [sourceWidth,sourceHeight]=dimensions(reference);need(hash(reference)===b.reference.sha256);
  if(sprite)need(
   (b.width===Math.floor((sourceWidth+2)/4)&&b.height===Math.floor((sourceHeight+2)/4))||
   (b.width===448&&b.height===352),'PORTRAIT_PRODUCTION_SPRITE_CANVAS');
  phase='render';const png=await render(b,reference,officialRequestId,signal);
  const [w,h]=dimensions(png);
  need(input.stage==='pixel-source'||w===b.width&&h===b.height,'PORTRAIT_PRODUCTION_RESULT_SIZE');
  if(sprite)need(png[24]===8&&png[25]===6,'PORTRAIT_PRODUCTION_SPRITE_RGBA');
  signal?.throwIfAborted();phase='publish';
  const terminal=await pds.publish(claim,{basis:b.basis,sha256:hash(png),base64:png.toString('base64')});
  const resultRef=productionRef(input);need(exact(terminal,['ok','resultRef'])&&terminal.ok===true&&terminal.resultRef===resultRef);
  return {state:'completed',taskId,resultRef};
 }catch(error){
  const state=claim?db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId):null;
  if(state?.status==='completed')return {state:'completed',taskId,resultRef:state.result_ref};
  let failed=false;
  try{failed=claim&&await retrySqliteBusy(()=>finishFail(db,claim,lane),taskId);}catch{}
  return {state:failed?'failed':claim?'requires_reconciliation':'not_claimable',taskId,phase,
   code:/^PORTRAIT_PRODUCTION_[A-Z_0-9]+$/u.test(error.message)?error.message:'PORTRAIT_PRODUCTION_JOB_FAILED'};
 }finally{db.close();}
}
