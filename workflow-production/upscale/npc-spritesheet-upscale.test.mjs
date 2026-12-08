import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,sha} from '../image/vendor/planner-f24d23a/envelope.mjs';
import {createNpcSpriteUpscale} from './npc-spritesheet-upscale.mjs';

const type='npc.animation.spritesheet.upscale',schema='ngs.npc-animation-spritesheet-upscale';
const oid='request.official.'+'a'.repeat(64),sourceItemId='request.official.'+'b'.repeat(64);
const key='npc_spritesheet_upscale',taskId='workflow.task.'+sha(canonical([oid,key]));
const route='/v1/npcs/ownership/workflow-spritesheet-upscale';
const resultRef='binari/npcs/npc.seojin/spritesheets/'+oid+'/sw/quarter/metadata.json';
const hash='c'.repeat(64);
const png=(px,i)=>{
 const bytes=Buffer.alloc(70);
 Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(bytes);
 bytes.writeUInt32BE(px,16);bytes.writeUInt32BE(px,20);bytes[24]=8;bytes[25]=6;bytes[30]=i;
 Buffer.from('0000000049454e44ae426082','hex').copy(bytes,bytes.length-12);
 return bytes;
};
function fixture(t){
 const d=realpathSync(mkdtempSync(join(tmpdir(),'sprite-upscale-test-')));
 const dbPath=join(d,'db.sqlite'),db=new DatabaseSync(dbPath);
 chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(d,{recursive:true,force:true});});
 const frames=Array.from({length:16},(_,i)=>png(512,i));
 const manifest=frames.map((bytes,index)=>({index,width:512,height:512,sha256:sha(bytes),bytes:bytes.length}));
 const payload={schemaVersion:schema,projectId:'binari',npcId:'npc.seojin',name:'Seojin scale test',sourceItemId,
  sourceVariant:'quarter',direction:'sw',sourceFrameSha256:manifest.map(f=>f.sha256)};
 const raw=canonical(payload);
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
  request_type TEXT,project_id TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,reason TEXT);
 CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_key TEXT,task_type TEXT,
  worker_type TEXT,status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,
  result_ref TEXT,task_input TEXT,depends_on_task_id TEXT,save_started_at INTEGER);`);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,?,'binari',?,?,?,NULL)").run(oid,type,schema,raw,sha(raw));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,'upscale','pending',0,1,NULL,?,NULL,NULL)").run(taskId,oid,key,type,raw);
 return {dbPath,db,payload,frames,manifest};
}
test('explicit 2× renders one ordered pinned 16-frame sequence to a new item',async t=>{
 const {dbPath,db,payload,frames,manifest}=fixture(t),order=[];
 const out=createNpcSpriteUpscale({async call(path,{body,binary}){
  if(!body){assert.equal(path,route);return {enabled:true,schemaVersion:'workflow.npc-spritesheet-upscale-write'};}
  assert.equal(body.claim.officialRequestId,oid);assert.equal(body.claim.taskId,taskId);
  if(path.endsWith('/read'))return {...payload,manifestSha256:hash,frames:manifest};
  assert.equal(body.manifestSha256,hash);
  if(path.endsWith('/asset')){assert.equal(binary,true);order.push(body.index);return frames[body.index];}
  assert.equal(path,route);assert.equal(body.artifact.variant,'quarter');assert.equal(body.artifact.upscaleFactor,2);
  assert.equal(body.artifact.sourceWidth,2048);assert.equal(body.artifact.width,1024);
  assert.deepEqual(body.artifact.frames.map(x=>x.sha256),frames.map((_,i)=>sha(png(1024,i))));
  return {ok:true,resultRef};
 }});
 assert.equal(await out.ready(),true);
 assert.equal(out.next(dbPath).taskId,taskId);
 let runs=0;
 const done=await out.run({dbPath,taskId,officialRequestId:oid,renderNpc:async opts=>{
  runs++;assert.deepEqual(opts.frames,frames);assert.equal(opts.width,512);assert.equal(opts.outputWidth,1024);
  return frames.map((_,i)=>png(1024,i));
 }});
 assert.deepEqual(order,[...frames.keys()]);assert.equal(runs,1);
 assert.equal(done.state,'completed');assert.equal(done.resultRef,resultRef);assert.equal(out.next(dbPath),null);
 assert.equal(db.prepare('SELECT result_ref FROM workflow_tasks').get().result_ref,resultRef);
});
test('source changed after picking edition: refuses before SeedVR2 or publish',async t=>{
 const {dbPath,payload,manifest}=fixture(t);
 const out=createNpcSpriteUpscale({async call(path){
  if(path.endsWith('/read'))return {...payload,manifestSha256:hash,frames:manifest};
  if(path.endsWith('/asset'))return png(512,99);
  assert.fail('must not publish');
 }});
 const done=await out.run({dbPath,taskId,officialRequestId:oid,renderNpc:()=>assert.fail('must not render')});
 assert.equal(done.state,'failed');assert.equal(done.code,'NPC_SPRITESHEET_UPSCALE_SOURCE_CHANGED');
});

test('upscale capability refuses request DTO schema even when enabled',async()=>{
 const out=createNpcSpriteUpscale({call:async path=>{
  assert.equal(path,route);return {enabled:true,schemaVersion:schema};
 }});
 assert.equal(await out.ready(),false);
});
