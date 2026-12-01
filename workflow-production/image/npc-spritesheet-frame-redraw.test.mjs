import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {nextSpriteRedraw,runSpriteRedraw,spriteRedrawFamily,spriteRedrawKey,spriteRedrawOperation} from './npc-spritesheet-frame-redraw.mjs';
import {fitSpriteFrameCanvas} from './npc-sprite-frame-canvas.mjs';
import {localPorts,spriteRedrawPath} from './local-ports.mjs';

const officialRequestId='request.official.'+'a'.repeat(64), source='request.official.'+'b'.repeat(64);
const taskId='workflow.task.'+sha(canonical([officialRequestId,spriteRedrawKey]));
function png(width=4,height=4,value=0){
 const b=Buffer.alloc(70,value);
 Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12);
 b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);b[24]=8;b[25]=6;
 return b;
}
const current=png(),previous=png(4,4,1),rendered=png(4,4,2);
function fixture(t,index){
 const d=realpathSync(mkdtempSync(join(tmpdir(),'npc-redraw-test-'))),dbPath=join(d,'test.sqlite'),db=new DatabaseSync(dbPath);
 chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(d,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
   request_type TEXT, project_id TEXT, schema_version TEXT, payload TEXT, payload_sha256 TEXT,reason TEXT);
  CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,
   task_key TEXT,task_type TEXT,worker_type TEXT,status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,
   result_ref TEXT,task_input TEXT,depends_on_task_id TEXT);`);
 const payload={schemaVersion:'ngs.npc-spritesheet-frame-redraw.v1',projectId:'binari',
  target:{kind:'spritesheet',root:'canonical-files/binari/npcs',path:`npc.seojin/spritesheets/${source}/se/quarter/frames/raw-${index}.png`},
  expected:{revision:8,officialRequestId:source},content:{sha256:sha(current),previousSha256:index?sha(previous):null,motionPrompt:'Change the pose'}};
 const body=canonical(payload);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,?,'binari',?,?,?,NULL)").run(officialRequestId,spriteRedrawFamily,payload.schemaVersion,body,sha(body));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,'image','pending',0,1,NULL,?,NULL)").run(taskId,officialRequestId,spriteRedrawKey,spriteRedrawOperation,body);
 const resultRef='binari/npcs/'+payload.target.path, receipt={ok:true,resultRef};
 let publish=0,render=0;
 const seen=[],opts={dbPath,taskId,officialRequestId,pds:{
  readSpriteFrameRedrawResult:async()=>null,
  readSpriteFrameRedraw:async(claim)=>{
   assert.deepEqual(claim,{officialRequestId,taskId,projectId:'binari',payloadSha256:sha(body),claimStamp:db.prepare('SELECT updated_at FROM workflow_tasks').get().updated_at});
   return {...payload,width:4,height:4};
  },
  readSpriteFrameRedrawAsset:async(_,role)=>{seen.push(role);return role==='current'?current:previous;},
  publishSpriteFrameRedraw:async(_,artifact)=>{
   assert.deepEqual(artifact,{sha256:sha(rendered),base64:rendered.toString('base64'),bytes:rendered.length});
   publish++;
   return receipt;
  }
 },renderSpriteFrame:async input=>{
  render++;
  assert.deepEqual(input,{motionPrompt:'Change the pose',width:4,height:4,variant:'quarter',
   current:{assetId:sha(current)+'.png',sha256:sha(current),base64:current.toString('base64')},
   previous:index?{assetId:sha(previous)+'.png',sha256:sha(previous),base64:previous.toString('base64')}:null});
  return rendered;
 }};
 return {dbPath,db,opts,receipt,resultRef,seen,counts:()=>({publish,render})};
}
for(const index of [0,3])test('redraw attaches only the exact requested frame evidence: '+index,async t=>{
 const f=fixture(t,index);
 assert.deepEqual({...nextSpriteRedraw(f.dbPath)},{taskId,officialRequestId});
 assert.deepEqual(await runSpriteRedraw(f.opts),{state:'completed',taskId,resultRef:f.resultRef});
 assert.deepEqual(f.seen,index?['current','previous']:['current']);
 assert.deepEqual(f.counts(),{render:1,publish:1});
 assert.equal(f.db.prepare('SELECT status FROM workflow_tasks').get().status,'completed');
 assert.equal((await runSpriteRedraw(f.opts)).state,'not_claimable');
});
test('changed predecessor and incorrect render dimensions cannot publish',async t=>{
 const f=fixture(t,1);
 f.opts.pds.readSpriteFrameRedrawAsset=async()=>current;
 assert.deepEqual(await runSpriteRedraw(f.opts),{state:'failed',taskId,code:'NPC_SPRITESHEET_REDRAW_REFERENCE_CHANGED'});
 assert.deepEqual(f.counts(),{render:0,publish:0});
 f.db.exec("UPDATE workflow_tasks SET status='pending'");
 f.opts.pds.readSpriteFrameRedrawAsset=async(_,role)=>role==='current'?current:previous;
 f.opts.renderSpriteFrame=async()=>png(7,4);
 assert.deepEqual(await runSpriteRedraw(f.opts),{state:'failed',taskId,code:'NPC_SPRITESHEET_REDRAW_OUTPUT_INVALID'});
 assert.deepEqual(f.counts(),{render:0,publish:0});
});
test('already published redraw is completed with zero model calls',async t=>{
 const f=fixture(t,0);
 f.opts.pds.readSpriteFrameRedrawResult=async()=>f.receipt;
 assert.equal((await runSpriteRedraw(f.opts)).state,'completed');
 assert.deepEqual(f.counts(),{render:0,publish:0});
});
test('a lost publish acknowledgement reconciles without a second model call',async t=>{
 const f=fixture(t,0);
 let n=0;
 f.opts.pds.readSpriteFrameRedrawResult=async()=>n++===0?null:f.receipt;
 f.opts.pds.publishSpriteFrameRedraw=async()=>{throw new Error('reply lost');};
 assert.equal((await runSpriteRedraw(f.opts)).state,'completed');
 assert.deepEqual(f.counts(),{render:1,publish:0});
});
test('PDS redraw routes and capability are explicit',async()=>{
 const calls=[],pds=localPorts({transport:async o=>{calls.push(o);return {enabled:true,schemaVersion:'workflow.npc-spritesheet-frame-redraw.v1'};}});
 const claim={officialRequestId,taskId};
 assert.equal(await pds.capability(undefined,spriteRedrawOperation),true);
 await pds.readSpriteFrameRedrawResult(claim);
 await pds.readSpriteFrameRedraw(claim);
 await pds.readSpriteFrameRedrawAsset(claim,'previous');
 await pds.publishSpriteFrameRedraw(claim,{sha256:sha(rendered)});
 assert.deepEqual(calls.map(c=>[c.path,c.body]),[
  [spriteRedrawPath,undefined],[spriteRedrawPath+'/result',{claim}],[spriteRedrawPath+'/read',{claim}],
  [spriteRedrawPath+'/asset',{claim,source:'previous'}],[spriteRedrawPath+'/publish',{claim,artifact:{sha256:sha(rendered)}}]]);
 assert.equal(calls[3].propAsset,true);
});
const ffmpeg='/opt/homebrew/bin/ffmpeg';
test('fit only replacement canvas: original dimensions retain exact bytes, resized dimensions match native frame',async()=>{
 const pixels=Buffer.alloc(8*4*4);
 for(let i=0;i<8;i++)pixels.writeUInt32LE(0xff332211,i*4);
 const out=spawnSync(ffmpeg,['-v','error','-f','rawvideo','-pix_fmt','rgba','-s','8x4','-i','pipe:0','-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],{input:pixels});
 assert.equal(out.status,0);
 assert.deepEqual(await fitSpriteFrameCanvas(out.stdout,{width:8,height:4,variant:'pixel',ffmpeg}),out.stdout);
 const fitted=await fitSpriteFrameCanvas(out.stdout,{width:4,height:4,variant:'pixel',ffmpeg});
 assert.equal(fitted.readUInt32BE(16),4);assert.equal(fitted.readUInt32BE(20),4);assert.equal(fitted[25],6);
});
