import {retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {productionType,eightExpansionSchema,productionGraph,productionRef,spritePortraitStages} from './portrait-production-contract.mjs';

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
// Portrait originals have no postprocess lane. Keep only owned read
// recovery above for an interrupted pre-cutover worker and historical assets.
export function nextProduction(dbPath,lane){
 need(validLane(lane));assertDatabasePath(dbPath);return null;
}
export async function runProduction({taskId,officialRequestId,lane}){
 need(validLane(lane)&&/^request\.official\.[a-f0-9]{64}$/u.test(officialRequestId)&&/^workflow\.task\.[a-f0-9]{64}$/u.test(taskId));
 return {state:'not_claimable',taskId};
}
