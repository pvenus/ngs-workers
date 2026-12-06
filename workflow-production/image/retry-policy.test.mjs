import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {workflowTaskEligibleSql as image} from './workflow-ready.mjs';
test('one minute and 30 attempts apply only to fast tasks; exact old limits stay intact',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE workflow_tasks (status TEXT, retry_count INT, retry_limit INT, updated_at INT)');
  const put=db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?)');
  const now=Date.now();
  const rows=[['failed',3,30,now-59_000],['failed',3,30,now-61_000],['failed',29,30,now-61_000],
    ['failed',30,30,now-61_000],['failed',3,3,now-700_000],['failed',2,3,now-61_000],['failed',2,3,now-601_000]];
  for(const row of rows)put.run(...row);
  for(const eligible of [image])
   assert.deepEqual(db.prepare(`SELECT rowid FROM workflow_tasks WHERE ${eligible(db)}`).all().map(r=>r.rowid),[2,3,7]);
 }finally{db.close();}
});

test('provider Blocked is recorded only for the exact failed attempt; retry behavior is unchanged',async()=>{
 const {markWorkflowTaskFailed}=await import('./workflow-ready.mjs');
 const {finishPortraitRead}=await import('./portrait-read-owner.mjs');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE workflow_tasks(task_id TEXT,official_request_id TEXT,worker_type TEXT,status TEXT,
   updated_at INT,result_ref TEXT,retry_count INT,retry_limit INT,portrait_read_owner_pid INT)`);
  const now=Date.now();
  const claim={taskId:'portrait',officialRequestId:'request',claimStamp:now,workerType:'image'};
  const error=Object.assign(Error('WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED'),{blockReason:'tool_denied'});
  db.prepare("INSERT INTO workflow_tasks VALUES ('portrait','request','image','running',?,NULL,3,30,?)").run(now,process.pid);
  assert.equal(finishPortraitRead(db,{...claim,claimStamp:now-1},{failed:true,error}),false);
  assert.equal(finishPortraitRead(db,claim,{failed:true,error}),true);
  const read=()=>db.prepare('SELECT * FROM workflow_tasks').get();
  const first=read();
  assert.equal(first.status,'failed');assert.equal(first.blocked_at,first.updated_at);
  assert.equal(first.blocked_detail,first.updated_at+':tool_denied');
  assert.equal(first.retry_count,3);assert.equal(first.portrait_read_owner_pid,null);
  db.prepare("UPDATE workflow_tasks SET status='running',updated_at=?,retry_count=4").run(first.updated_at+1);
  assert.equal(markWorkflowTaskFailed(db,{...claim,claimStamp:first.updated_at+1,error:Error('WORKFLOW_IMAGE_NATIVE_TIMEOUT')}),true);
  const retry=read();
  assert.equal(retry.status,'failed');assert.equal(retry.retry_count,4);
  assert.notEqual(retry.updated_at,retry.blocked_at);
 }finally{db.close();}
});

test('background conflict prompt binds to exactly the failed claim and preserves the reason column',async()=>{
 const {markWorkflowTaskFailed}=await import('./workflow-ready.mjs');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE workflow_tasks(task_id TEXT,official_request_id TEXT,worker_type TEXT,status TEXT,
   updated_at INT,result_ref TEXT)`);
  const claim={taskId:'layer',officialRequestId:'request',claimStamp:80,workerType:'image'};
  const prompt={plate:'middle-props',prompt:'Keep the prop shape.',transparent:true,referenceCount:2};
  const error=Object.assign(Error('WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED'),
   {blockReason:'source_conflict',blockPrompt:{...prompt,path:'/tmp/private'}});
  db.exec("INSERT INTO workflow_tasks VALUES ('layer','request','image','running',80,NULL)");
  assert.equal(markWorkflowTaskFailed(db,{...claim,claimStamp:79,error}),false);
  assert.equal(db.prepare('SELECT blocked_image_prompt FROM workflow_tasks').get().blocked_image_prompt,null);
  assert.equal(markWorkflowTaskFailed(db,{...claim,error}),true);
  const row=db.prepare('SELECT * FROM workflow_tasks').get();
  assert.equal(row.blocked_detail,row.updated_at+':source_conflict');
  assert.deepEqual(JSON.parse(row.blocked_image_prompt),{stamp:row.updated_at,...prompt});
 }finally{db.close();}
});
