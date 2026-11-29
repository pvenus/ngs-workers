import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {productionGraph,productionRef,productionType,eightExpansionSchema} from './portrait-production-contract.mjs';
import {nextProduction,runProduction} from './portrait-production-runner.mjs';
import {productionImageRenderer} from './portrait-production-render.mjs';
import * as post from '../postprocess/portrait-production-runner.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const png=Buffer.alloc(57);
Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(png);
png.writeUInt32BE(4,16);png.writeUInt32BE(4,20);

test('image and postprocess claim distinct v2 tasks through existing production runner with real SQLite and exact stage pins',async t=>{
 const folder=mkdtempSync(join(realpathSync(tmpdir()),'ngs-portrait-expansion-'));
 const dbPath=join(folder,'db.sqlite'),db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});chmodSync(dbPath,0o600);
 db.exec(`CREATE TABLE workflow_runs(official_request_id,request_type,schema_version,state,reason,payload,payload_sha256,project_id,registered_at);
 CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,depends_on_task_id,task_input,status,result_ref,updated_at,retry_count,save_started_at,portrait_read_owner_pid);`);
 const officialRequestId='request.official.'+'a'.repeat(64);
 const payload={npcId:'npc.fixture',projectId:'binari',schemaVersion:eightExpansionSchema,portraits:[{id:'standard-idle',sha256:hash(png)}]};
 const body=canonical(payload);
 db.prepare('INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,?,?,?)').run(officialRequestId,'npc.portrait.eight-way',eightExpansionSchema,'planned',null,body,hash(body),'binari',1);
 for(const q of productionGraph(payload)){
  const id=k=>'workflow.task.'+hash(canonical([officialRequestId,k]));
  db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,?,'pending',NULL,1,0,NULL,NULL)").run(id(q.key),officialRequestId,q.key,productionType,q.workerType,q.depends&&id(q.depends),canonical(q.input));
 }
 assert.equal(productionGraph(payload).length,35);
 const reference={sha256:hash(png),assetId:hash(png)+'.png',base64:png.toString('base64')};
 const processLane=async (lane,select,run,render)=>{
  const target=select(dbPath,lane);
  const {task_input,worker_type}=db.prepare('SELECT task_input,worker_type FROM workflow_tasks WHERE task_id=?').get(target.taskId);
  assert.equal(worker_type,lane);const input=JSON.parse(task_input);
  const resultRef=productionRef(input);
  const pds={async read(claim){assert.equal(claim.payloadSha256,hash(body));return {...input,reference,basis:'b'.repeat(64),character:{},width:4,height:4};},
   async publish(claim,a){assert.equal(a.sha256,hash(png));db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(resultRef,claim.taskId);return {ok:true,resultRef};}};
  const result=await run({...target,dbPath,lane,render,pds});
  assert.equal(result.state,'completed');assert.equal(result.resultRef,resultRef);return input;
 };
 assert.equal((await processLane('image',nextProduction,runProduction,productionImageRenderer(async data=>{
  assert.equal(data.posePreset,'standard-idle');assert.equal(data.imageStyle,'original-eight-way.v1');return png;
 }))).stage,'original');
 assert.equal((await processLane('postprocess',post.nextProduction,post.runProduction,async b=>{
  assert.equal(b.stage,'quarter');assert.equal(b.sourceId,'standard-idle');return png;
 })).stage,'quarter');
});
