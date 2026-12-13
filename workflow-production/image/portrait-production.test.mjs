import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {productionGraph,productionRef,productionType,eightExpansionSchema,sixRawSchema} from './portrait-production-contract.mjs';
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

test('retired direction repair has no selectable or direct claim in either image or postprocess worker',async t=>{
 const folder=mkdtempSync(join(realpathSync(tmpdir()),'ngs-portrait-repair-'));
 const dbPath=join(folder,'db.sqlite'),db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});chmodSync(dbPath,0o600);
 db.exec(`CREATE TABLE workflow_runs(official_request_id,request_type,schema_version,state,reason,payload,payload_sha256,project_id,registered_at);
 CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,depends_on_task_id,task_input,status,result_ref,updated_at,retry_count,save_started_at,portrait_read_owner_pid);`);
 const officialRequestId='request.official.'+'a'.repeat(64);
 const payload={npcId:'npc.fixture',projectId:'binari',schemaVersion:'ngs.npc-portrait-regenerate-direction',
  portrait:{sourceId:'standard-idle',sourceSha256:'b'.repeat(64),officialRequestId:'request.official.'+'c'.repeat(64)},
  target:{direction:'n',sha256:'d'.repeat(64)}};
 const body=canonical(payload),requestType='npc.portrait.regenerate-direction';
 db.prepare('INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,?,?,?)').run(officialRequestId,requestType,payload.schemaVersion,'planned',null,body,hash(body),'binari',1);
 const graph=productionGraph(payload);assert.equal(graph.length,6);
 for(const q of graph){
  const id=k=>'workflow.task.'+hash(canonical([officialRequestId,k]));
  db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,?,'pending',NULL,1,0,NULL,NULL)").run(id(q.key),officialRequestId,q.key,productionType,q.workerType,q.depends&&id(q.depends),canonical(q.input));
 }
 assert.equal(nextProduction(dbPath,'image'),null);
 assert.equal(post.nextProduction(dbPath,'postprocess'),null);
 for(const q of graph){
  const lane=q.workerType,runner=lane==='image'?{runProduction}:post;
  const result=await runner.runProduction({officialRequestId,taskId:'workflow.task.'+hash(canonical([officialRequestId,q.key])),
   dbPath,lane,render:async()=>assert.fail('retired repair rendered'),
   pds:{read:async()=>assert.fail('retired repair read')}});
  assert.equal(result.state,'not_claimable');
 }
});

test('historical six-way graph keeps exact derivatives for proof but workers never claim them',async t=>{
 const schemaVersion='ngs.npc-portrait-six-way.v1';
 const payload={npcId:'npc.fixture',projectId:'binari',schemaVersion,portraits:[{id:'standard-idle',sha256:hash(png)}]};
 const {productionGraph:postGraph}=await import('../postprocess/portrait-production-contract.mjs');
 const sprite=task=>task.input.stage.startsWith('sprite-');
 const graph=productionGraph(payload);
 assert.deepEqual(graph,postGraph(payload));
 assert.equal(graph.length,39);
 const sprites=graph.filter(sprite);
 assert.equal(sprites.length,12);
 for(const direction of ['n','ne','se','s','sw','nw']){
  const siblings=sprites.filter(q=>q.input.direction===direction);
  assert.deepEqual(siblings.map(q=>[q.input.stage,q.workerType,q.depends]),[
   ['sprite-quarter','postprocess','portrait8p_0_original_'+direction],
   ['sprite-pixel','postprocess','portrait8p_0_original_'+direction]]);
 }
 assert.equal(sprites.some(q=>['e','w','center'].includes(q.input.direction)),false);
 assert.equal(productionGraph({...payload,schemaVersion:eightExpansionSchema}).filter(sprite).length,0);
 assert.equal(graph.find(q=>q.key==='portrait8p_0_pixel_ne').depends,'portrait8p_0_pixel_source_ne');
 const folder=mkdtempSync(join(realpathSync(tmpdir()),'ngs-portrait-sprite-'));
 const dbPath=join(folder,'db.sqlite'),db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});chmodSync(dbPath,0o600);
 db.exec(`CREATE TABLE workflow_runs(official_request_id,request_type,schema_version,state,reason,payload,payload_sha256,project_id,registered_at);
 CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,depends_on_task_id,task_input,status,result_ref,updated_at,retry_count,save_started_at,portrait_read_owner_pid);`);
 const officialRequestId='request.official.'+'a'.repeat(64),body=canonical(payload);
 db.prepare('INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,?,?,?)').run(officialRequestId,'npc.portrait.eight-way',schemaVersion,'planned',null,body,hash(body),'binari',1);
 const id=k=>'workflow.task.'+hash(canonical([officialRequestId,k]));
 const add=db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,?,?,?,1,0,NULL,NULL)");
 for(const q of graph.filter(x=>x.input.direction==='n')){
  const status=q.input.stage==='original'?'completed':'pending';
  add.run(id(q.key),officialRequestId,q.key,productionType,q.workerType,q.depends&&id(q.depends),canonical(q.input),status,
   status==='completed'?productionRef(q.input):null);
 }
 assert.equal(post.nextProduction(dbPath,'postprocess'),null);
 for(const target of sprites.filter(x=>x.input.direction==='n')){
  const args={dbPath,taskId:id(target.key),officialRequestId,lane:'postprocess'};
  const result=await post.runProduction({...args,render:async()=>assert.fail('retired six-way rendered'),
   pds:{read:async()=>assert.fail('retired six-way read')}});
  assert.equal(result.state,'not_claimable');
 }
 assert.deepEqual(db.prepare("SELECT status FROM workflow_tasks WHERE task_key='portrait8p_0_quarter_n'").get().status,'pending');
});

test('direction replacement uses exactly the ordinary image parameters and center reference',async()=>{
 const seen=[],render=productionImageRenderer(async input=>{seen.push(input);return png;});
 const common={character:{name:'fixture'},sourceId:'standard-idle',width:4,height:4,
  reference:{assetId:hash(png)+'.png',sha256:hash(png),base64:png.toString('base64')}};
 const oid='request.official.'+'a'.repeat(64);
 for(const direction of ['n','ne','se','s','sw','nw'])for(const stage of ['original','pixel-source']){
  const b={...common,direction,stage};
  await render(b,png,oid);
  await render({...b,repair:{portraitRequestId:'request.official.'+'b'.repeat(64),targetSha256:'c'.repeat(64)}},png,oid);
  assert.deepEqual(seen.at(-1),seen.at(-2));
  if(direction==='s'&&stage==='original'){
   assert.equal(seen.at(-1).direction,'s');
   assert.match(seen.at(-1).poseDirection,/subject to the requested facing/);
   assert.doesNotMatch(seen.at(-1).poseDirection,/rotat/i);
  }
 }
});


test('raw six-way runs only in image worker, preserving provider PNG bytes even at a different size',async t=>{
 const folder=mkdtempSync(join(realpathSync(tmpdir()),'ngs-portrait-six-raw-'));
 const dbPath=join(folder,'db.sqlite'),db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});chmodSync(dbPath,0o600);
 db.exec(`CREATE TABLE workflow_runs(official_request_id,request_type,schema_version,state,reason,payload,payload_sha256,project_id,registered_at);
 CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,depends_on_task_id,task_input,status,result_ref,updated_at,retry_count,save_started_at,portrait_read_owner_pid);`);
 const officialRequestId='request.official.'+'a'.repeat(64);
 const payload={npcId:'npc.fixture',projectId:'binari',schemaVersion:sixRawSchema,portraits:[{id:'standard-idle',sha256:hash(png)}]};
 const body=canonical(payload),tasks=productionGraph(payload);
 assert.equal(tasks.length,6);
 db.prepare('INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,?,?,?)').run(officialRequestId,'npc.portrait.eight-way',sixRawSchema,'planned',null,body,hash(body),'binari',1);
 for(const q of tasks)
  db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,?,'pending',NULL,1,0,NULL,NULL)").run(
   'workflow.task.'+hash(canonical([officialRequestId,q.key])),officialRequestId,q.key,productionType,q.workerType,q.depends,canonical(q.input));
 assert.equal(post.nextProduction(dbPath,'postprocess'),null);
 const reference={sha256:hash(png),assetId:hash(png)+'.png',base64:png.toString('base64')};
 const generated=Buffer.from(png);generated.writeUInt32BE(14,16);generated.writeUInt32BE(9,20);
 for(let i=0;i<6;i++){
  const selected=nextProduction(dbPath,'image');
  const input=JSON.parse(db.prepare('SELECT task_input FROM workflow_tasks WHERE task_id=?').get(selected.taskId).task_input);
  const resultRef=productionRef(input,officialRequestId);
  const pds={async read(){return {...input,reference,basis:'b'.repeat(64),character:{},width:4,height:4};},
   async publish(claim,a){assert.equal(a.base64,generated.toString('base64'));
    db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(resultRef,claim.taskId);
    return {ok:true,resultRef};}};
  const r=await runProduction({...selected,dbPath,lane:'image',pds,
   render:productionImageRenderer(async b=>{assert.equal(b.imageStyle,'original-eight-way.v1');return generated;})});
  assert.equal(r.state,'completed');assert.equal(r.resultRef,resultRef);
 }
 assert.equal(nextProduction(dbPath,'image'),null);
});
