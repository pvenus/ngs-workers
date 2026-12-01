import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {nextNpcSpritesheetFromPath,npcSpritesheetOperation,runNpcSpritesheetFromPath,spriteDirections} from './npc-spritesheet-worker.mjs';
import {packSpriteRgba,npcSheetGeometry,pngSheetShape} from '../postprocess/npc-spritesheet-layout.mjs';
import {startSpriteSheetReadiness} from './npc-spritesheet-ready.mjs';
import {localPorts,npcSpritesheetPath} from './local-ports.mjs';

const oid='request.official.'+'a'.repeat(64);
const key=(d,v,finish=false)=>'npc_spritesheet_'+d+'_'+v+(finish?'_postprocess':'');
const id=(...args)=>'workflow.task.'+sha(canonical([oid,key(...args)]));
const request={schemaVersion:'ngs.npc-animation-spritesheet.v1',projectId:'binari',npcId:'npc.seojin',name:'강공격',portraitName:'standard-combat',
 variants:['quarter','pixel'],motionPrompt:'큰 검을 휘두르고 회수하는 제자리 동작'};
function fixture(t,payload=request){
 const d=realpathSync(mkdtempSync(join(tmpdir(),'npc-sprite-test-'))),dbPath=join(d,'test.sqlite'),db=new DatabaseSync(dbPath);
 chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(d,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
   request_type TEXT, project_id TEXT, schema_version TEXT, payload TEXT, payload_sha256 TEXT,reason TEXT);
  CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,
   task_key TEXT,task_type TEXT,worker_type TEXT,status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,
   result_ref TEXT,task_input TEXT,depends_on_task_id TEXT);`);
 const body=canonical(payload);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,'npc.animation.spritesheet','binari',?,?,?,NULL)")
  .run(oid,payload.schemaVersion,body,sha(body));
 const add=db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id) VALUES(?,?,?,?,?,'pending',?,?)");
 for(const direction of spriteDirections)for(const variant of payload.variants)for(const finish of [false,true]){
  add.run(id(direction,variant,finish),oid,key(direction,variant,finish),finish?'npc.animation.spritesheet.postprocess':npcSpritesheetOperation,
   finish?'postprocess':'image',canonical({...payload,direction,variant}),finish?id(direction,variant):null);
 }
 return {d,dbPath,db};
}
function placeholder(width,height){
 const b=Buffer.alloc(70);
 Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12);
 b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);b[24]=8;b[25]=6;
 return b;
}
const reference=placeholder(400,400), refSha=sha(reference);
const packed=placeholder(npcSheetGeometry.width,npcSheetGeometry.height);
import {nextSpritePostprocess,runSpritePostprocess} from '../postprocess/npc-spritesheet-postprocess.mjs';
function pdsFor(direction,variant){
 return {
  readNpcSpritesheet:async claim=>{
   assert.deepEqual(Object.keys(claim).sort(),['claimStamp','officialRequestId','payloadSha256','projectId','taskId']);
   return {...request,variants:[variant],direction,referenceSha256:refSha,reference:{
    referencePath:'npcs/npc.seojin/assets/portraits/test.png',sha256:refSha,direction:direction==='w'?'sw':direction,stage:'original'}};
  },
  readNpcSpritesheetAsset:async()=>reference
 };
}
test('any selected image can run first; finish is paired only with its own raw PNG, pixel uses V2V stage',async t=>{
 const {dbPath,d,db}=fixture(t),checkpointRoot=join(d,'checkpoint');
 const sent=[],pixel=[];
 const go=(dir,v)=>runNpcSpritesheetFromPath({dbPath,taskId:id(dir,v),officialRequestId:oid,pds:pdsFor(dir,v),checkpointRoot,
  renderSpriteSheet:async input=>{assert.equal(input.variant,v);return packed;}});
 const finish=(dir,v)=>runSpritePostprocess({dbPath,taskId:id(dir,v,true),officialRequestId:oid,checkpointRoot,
  pack:async raw=>{assert.deepEqual(raw,packed);return packed;},
  renderScale:async input=>{pixel.push(input);return input.frames;},
  pds:{publish:async (claim,hash,artifact)=>{
   assert.equal(claim.taskId,id(dir,v,true));assert.equal(hash,refSha);assert.equal(artifact.variant,v);
   sent.push([dir,v]);return {ok:true,resultRef:`binari/npcs/npc.seojin/spritesheets/${oid}/${dir}/${v}/metadata.json`};
  }}});
 assert.ok(nextNpcSpritesheetFromPath(dbPath));
 assert.equal(nextSpritePostprocess(dbPath),null);
 assert.equal((await finish('w','pixel')).state,'not_claimable');
 assert.equal((await go('w','pixel')).state,'completed');
 assert.equal((await finish('n','pixel')).state,'not_claimable');
 assert.equal((await finish('w','quarter')).state,'not_claimable');
 assert.equal(nextSpritePostprocess(dbPath).taskId,id('w','pixel',true));
 assert.equal((await finish('w','pixel')).state,'completed');
 assert.equal((await go('n','quarter')).state,'completed');
 assert.equal((await finish('n','quarter')).state,'completed');
 assert.equal(pixel.length,1);assert.equal(pixel[0].pixelPostprocess,true);
 assert.deepEqual(sent,[['w','pixel'],['n','quarter']]);
 assert.equal(db.prepare("SELECT count(*) AS n FROM workflow_tasks WHERE status='pending'").get().n,28);
 assert.throws(()=>statSync(join(checkpointRoot,oid)),{code:'ENOENT'});
});

test('layout copies all 9 transparent cells at one anchor and fails closed on missing or overlapping poses',()=>{
 const w=1000,h=800,raw=Buffer.alloc(w*h*4);
 const draw=(x1,y1,wid,hei,value=255)=>{
  for(let y=y1;y<y1+hei;y++)for(let x=x1;x<x1+wid;x++){
   const i=(y*w+x)*4;raw[i]=x1&255;raw[i+1]=y1&255;raw[i+3]=value;
  }
 };
 for(let r=0;r<3;r++)for(let c=0;c<3;c++)draw(c*333+115+c,r*266+35+r,67-c,116+c);
 const packed=packSpriteRgba(raw,w,h);
 const alpha=(x,y)=>packed[(y*1344+x)*4+3];
 assert.equal(packed.length,1344*1056*4);
 for(let r=0;r<3;r++)for(let c=0;c<3;c++){
  assert.equal(alpha(c*448+224,r*352+325),255);
  assert.equal(alpha(c*448+224,r*352+328),0);
  assert.equal(alpha(c*448,r*352),0);
 }
 draw(115,35,67,116,0);
 assert.throws(()=>packSpriteRgba(raw,w,h),/MISSING_FRAME/);
 draw(115,35,67,116);
 draw(180,55,214,13);
 assert.throws(()=>packSpriteRgba(raw,w,h),/POSES_OVERLAP/);
 assert.deepEqual(pngSheetShape(placeholder(1344,1056)),{width:1344,height:1056});
});

test('existing image port uses claim-scoped exact read and binary asset routes',async()=>{
 const calls=[];
 const pds=localPorts({transport:async x=>{calls.push(x);return {enabled:true,schemaVersion:'workflow.npc-spritesheet-write.v1'};}});
 const claim={taskId:id('n','quarter')};
 assert.equal(await pds.capability(undefined,npcSpritesheetOperation),true);
 await pds.readNpcSpritesheet(claim);await pds.readNpcSpritesheetAsset(claim);
 assert.deepEqual(calls.map(({method,path,body})=>({method,path,body})),[
  {method:'GET',path:npcSpritesheetPath,body:undefined},{method:'POST',path:npcSpritesheetPath+'/read',body:{claim}},
  {method:'POST',path:npcSpritesheetPath+'/asset',body:{claim}}]);
 assert.equal(calls[2].propAsset,true);
});

test('readiness file matches PDS feature proof and uses a private atomic marker',t=>{
 const d=realpathSync(mkdtempSync(join(tmpdir(),'sprite-ready-'))),p=join(d,'npc-spritesheet-ready.json');
 const worker=startSpriteSheetReadiness(d,{clock:()=>1234,ffmpeg:process.execPath});
 t.after(()=>{worker.close();rmSync(d,{recursive:true,force:true});});
 worker.setReady(true);
 assert.equal(statSync(p).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(readFileSync(p)),{schemaVersion:'workflow.npc-spritesheet-renderer-ready.v3',provider:'codex-native-imagegen',checkedAt:1234});
 worker.setReady(false);
 assert.throws(()=>statSync(p),{code:'ENOENT'});
});
