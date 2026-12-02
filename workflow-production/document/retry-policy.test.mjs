import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {workflowTaskEligibleSql as document,documentTaskEligibleSql} from './workflow-ready.mjs';
test('one minute and 30 attempts apply only to fast tasks; exact old limits stay intact',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE workflow_tasks (status TEXT, retry_count INT, retry_limit INT, updated_at INT)');
  const put=db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?)');
  const now=Date.now();
  const rows=[['failed',3,30,now-59_000],['failed',3,30,now-61_000],['failed',29,30,now-61_000],
    ['failed',30,30,now-61_000],['failed',3,3,now-700_000],['failed',2,3,now-61_000],['failed',2,3,now-601_000]];
  for(const row of rows)put.run(...row);
  for(const eligible of [document])
   assert.deepEqual(db.prepare(`SELECT rowid FROM workflow_tasks WHERE ${eligible(db)}`).all().map(r=>r.rowid),[2,3,7]);
 }finally{db.close();}
});
test('new document category inputs may retry known failures before publication',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE workflow_tasks(status TEXT,retry_count INT,retry_limit INT,updated_at INT,task_type TEXT);
  CREATE TABLE workflow_runs(request_type TEXT,payload TEXT);
  INSERT INTO workflow_runs VALUES('npc.planning.add','{}');
  INSERT INTO workflow_tasks VALUES('failed',0,30,0,'npc.planning.add'),('failed',0,3,0,'npc.planning.add');`);
  assert.deepEqual(db.prepare(`SELECT t.rowid AS id FROM workflow_tasks t CROSS JOIN workflow_runs r WHERE ${documentTaskEligibleSql(db)}`).all().map(r=>r.id),[1]);
 }finally{db.close();}
});

test('explicit document blocked records presentation evidence without changing state or retries',async()=>{
 const {markWorkflowTaskFailed}=await import('./workflow-ready.mjs');
 const db=new DatabaseSync(':memory:');
 try{
  db.exec(`CREATE TABLE workflow_tasks(task_id TEXT,official_request_id TEXT,worker_type TEXT,status TEXT,
   updated_at INT,result_ref TEXT,retry_count INT,retry_limit INT)`);
  db.exec("INSERT INTO workflow_tasks VALUES ('id','request','document','running',10,NULL,30,30)");
  assert.equal(markWorkflowTaskFailed(db,{taskId:'id',officialRequestId:'request',workerType:'document',
   claimStamp:10,error:Error('REPRESENTATIVE_CODEX_REPORTED_BLOCKED')}),true);
  const row=db.prepare('SELECT * FROM workflow_tasks').get();
  assert.equal(row.status,'failed');assert.equal(row.blocked_at,row.updated_at);
  assert.equal(row.retry_count,30);assert.equal(row.retry_limit,30);
 }finally{db.close();}
});
