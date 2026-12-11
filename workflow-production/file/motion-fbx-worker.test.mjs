import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,realpathSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {motionFbxRuntimeReady,runMotionFbx} from './motion-fbx-worker.mjs';
import {parseArgs,pollMotionFbxOnce} from './runner.mjs';
import {motionFbxSchema,motionFbxType,buildMotionFbxTask,motionFbxRef,validateMotionFbx} from './motion-fbx-contract.mjs';
const fakeFbx=()=>Buffer.concat([Buffer.from('Kaydara FBX Binary  \0\x1a\0','latin1'),Buffer.alloc(20)]);
function fixture(t,raw=fakeFbx()){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ngs-motion-file-test-'))),dbPath=join(root,'planner.sqlite');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 writeFileSync(dbPath,'',{mode:0o600});const db=new DatabaseSync(dbPath);t.after(()=>db.close());
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,project_id,request_type,schema_version,state,reason,payload,payload_sha256,registered_at);
 CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id,worker_type,task_type,task_key,depends_on_task_id,result_ref,status,task_input,updated_at,retry_count,save_started_at)`);
 const officialRequestId='request.official.'+'a'.repeat(64);
 const input={projectId:'binari',schemaVersion:motionFbxSchema,presetId:'test-walk',label:'걷기',posePreset:'idle',
  fbxBase64:raw.toString('base64'),fbxSha256:createHash('sha256').update(raw).digest('hex')};
 const payload=validateMotionFbx(input),sha=createHash('sha256').update(payload).digest('hex');
 const task=buildMotionFbxTask(officialRequestId,input);
 db.prepare("INSERT INTO workflow_runs VALUES(?,?,?,?,'planned',NULL,?,?,1)").run(officialRequestId,'binari',motionFbxType,motionFbxSchema,payload,sha);
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,NULL,NULL,'pending',?,1,0,NULL)")
  .run(task.id,officialRequestId,'file',motionFbxType,task.key,JSON.stringify(task.input));
 return {dbPath,officialRequestId,taskId:task.id,db,task,input,raw};
}
test('file-worker claim reads only its hash-bound FBX and confirms PDS completion once',async t=>{
 const f=fixture(t),ref=motionFbxRef(f.input);let renders=0;
 const pds={async readMotionFbx(claim){
  assert.equal(claim.taskId,f.taskId);assert.equal(claim.officialRequestId,f.officialRequestId);
  assert.equal(f.db.prepare('SELECT status FROM workflow_tasks').get().status,'running');
  return {fbxBase64:f.input.fbxBase64,fbxSha256:f.input.fbxSha256};
 },async publishMotionFbx(claim,clips){
  assert.deepEqual(clips,{fixture:true});
  assert.equal(claim.claimStamp,f.db.prepare('SELECT updated_at FROM workflow_tasks').get().updated_at);
  f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=?").run(ref);
  return {ok:true,resultRef:ref};
 }};
 const render=async({bytes})=>{assert.deepEqual(bytes,f.raw);renders++;return {fixture:true};};
 const cfg={...f,pds,render};
 const receipt=await runMotionFbx(cfg);
 assert.equal(receipt.resultRef,ref);
 assert.equal((await runMotionFbx(cfg)).state,'not_claimable');assert.equal(renders,1);
});
test('incomplete PDS result cannot be marked complete or invoke rendering with a mismatched hash',async t=>{
 const f=fixture(t);
 const cfg={...f,pds:{async readMotionFbx(){return {fbxBase64:f.input.fbxBase64,fbxSha256:'0'.repeat(64)};}},
  render:()=>assert.fail('wrong hash must never render')};
 assert.deepEqual(await runMotionFbx(cfg),{state:'failed',taskId:f.taskId,code:'MOTION_FBX_SOURCE_UNAVAILABLE'});
 assert.equal(f.db.prepare('SELECT result_ref FROM workflow_tasks').get().result_ref,null);
});
test('dedicated motion poll has exact scope without taking the normal file mutation queue',async t=>{
 const f=fixture(t),args=['--execute','--db',f.dbPath,'--official-request-id',f.officialRequestId,'--task-id',f.taskId,'--operation',motionFbxType];
 assert.equal(parseArgs(args).operation,motionFbxType);
 const r=await pollMotionFbxOnce({dbPath:f.dbPath,ready:async()=>true,pds:{motionFbxReady:async()=>true},
  run:async row=>({state:'seen',taskId:row.taskId,officialRequestId:row.officialRequestId})});
 assert.deepEqual(r,{state:'seen',taskId:f.taskId,officialRequestId:f.officialRequestId});
});

test('real File worker uses the installed pinned guide and hands off eight verified clips', {
 skip:!process.env.NGS_TEST_REAL_MOTION_FBX},async t=>{
 const f=fixture(t,readFileSync(process.env.NGS_TEST_REAL_MOTION_FBX)),ref=motionFbxRef(f.input);
 assert.equal(await motionFbxRuntimeReady(),true);
 const pds={async readMotionFbx(claim){
  assert.equal(claim.taskId,f.taskId);
  return {fbxBase64:f.input.fbxBase64,fbxSha256:f.input.fbxSha256};
 },async publishMotionFbx(claim,clips){
  assert.deepEqual(Object.keys(clips),['n','ne','e','se','s','sw','w','nw']);
  assert.equal(new Set(Object.values(clips).map(v=>v.sha256)).size,8);
  for(const value of Object.values(clips)){
   const bytes=Buffer.from(value.base64,'base64');
   assert.equal(bytes.toString('ascii',4,8),'ftyp');
   assert.equal(createHash('sha256').update(bytes).digest('hex'),value.sha256);
  }
  f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=?").run(ref);
  return {ok:true,resultRef:ref};
 }};
 assert.deepEqual(await runMotionFbx({...f,pds}),{state:'completed',taskId:f.taskId,resultRef:ref});
});
