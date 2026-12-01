import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {nextNpcSpritesheetFromPath,npcSpritesheetOperation,runNpcSpritesheetFromPath,spriteDirections} from './npc-spritesheet-worker.mjs';
import {packSpriteRgba,npcSheetGeometry,pngSheetShape} from './npc-spritesheet-layout.mjs';
import {startSpriteSheetReadiness} from './npc-spritesheet-ready.mjs';
import {localPorts,npcSpritesheetPath} from './local-ports.mjs';

const oid='request.official.'+'a'.repeat(64);
const id=d=>'workflow.task.'+sha(canonical([oid,'npc_spritesheet_'+d]));
const request={schemaVersion:'ngs.npc-animation-spritesheet.v1',projectId:'binari',npcId:'npc.seojin',name:'강공격',portraitName:'standard-combat',
 variants:['quarter','pixel'],motionPrompt:'큰 검을 휘두르고 회수하는 제자리 동작'};
function fixture(t,payload=request){
 const d=realpathSync(mkdtempSync(join(tmpdir(),'npc-sprite-test-'))),dbPath=join(d,'test.sqlite'),db=new DatabaseSync(dbPath);
 chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(d,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
   request_type TEXT, project_id TEXT, schema_version TEXT, payload TEXT, payload_sha256 TEXT);
  CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,
   task_key TEXT,task_type TEXT,worker_type TEXT,status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,
   result_ref TEXT,task_input TEXT,depends_on_task_id TEXT);`);
 const body=canonical(payload);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,'npc.animation.spritesheet','binari',?,?,?)")
  .run(oid,payload.schemaVersion,body,sha(body));
 const add=db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id) VALUES(?,?,?,?,'image','pending',?,?)");
 for(const [i,direction] of spriteDirections.entries())add.run(id(direction),oid,'npc_spritesheet_'+direction,npcSpritesheetOperation,
  canonical({...payload,direction}),i?id(spriteDirections[i-1]):null);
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
function pdsFor(payload,direction,{publish=true,stage=(payload.variants.includes('quarter')?'sprite-quarter':'sprite-pixel')}={}){
 const referenceDirection=direction==='e'?'se':direction==='w'?'sw':direction;
 return {
  readNpcSpritesheet:async claim=>{
   assert.equal(claim.taskId,id(direction));assert.equal(claim.payloadSha256,sha(canonical(payload)));
   return {...payload,direction,referenceSha256:refSha,reference:{referencePath:'npcs/npc.seojin/assets/portraits/test.png',sha256:refSha,direction:referenceDirection,stage}};
  },
  readNpcSpritesheetAsset:async()=>reference,
  publishNpcSpritesheet:async(claim,referenceSha256,artifacts)=>{
   assert.equal(referenceSha256,refSha);
   assert.deepEqual(artifacts.map(x=>x.variant),payload.variants);
   for(const a of artifacts)assert.deepEqual(a,{variant:a.variant,base64:packed.toString('base64'),sha256:sha(packed),bytes:packed.length,...npcSheetGeometry});
   return publish?{ok:true,resultRef:`binari/npcs/npc.seojin/spritesheets/${oid}/${direction}/metadata.json`}:null;
  }
 };
}

test('eight direction chain is sequential; both variants use two serial native calls and one verified publication per direction',async t=>{
 const {dbPath,db}=fixture(t);
 const seen=[];
 let rendering=false,active=0;
 for(const [i,direction] of spriteDirections.entries()){
  assert.equal(nextNpcSpritesheetFromPath(dbPath).taskId,id(direction));
  const pds=pdsFor(request,direction);
  if(i+1<spriteDirections.length)assert.equal((await runNpcSpritesheetFromPath({dbPath,taskId:id(spriteDirections[i+1]),officialRequestId:oid,pds})).state,'not_claimable');
  const result=await runNpcSpritesheetFromPath({dbPath,taskId:id(direction),officialRequestId:oid,pds,
   renderSpriteSheet:async args=>{
    assert.equal(args.direction,direction);
    assert.equal(args.referenceDirection,direction==='e'?'se':direction==='w'?'sw':direction);
    assert.equal(rendering,false);rendering=true;active++;
    assert.equal(active,1);await new Promise(r=>setImmediate(r));
    seen.push([args.direction,args.variant]);rendering=false;active--;
    return packed;
   },packSheet:async bytes=>bytes});
  assert.equal(result.state,'completed');
 }
 assert.deepEqual(seen,spriteDirections.flatMap(d=>request.variants.map(v=>[d,v])));
 assert.equal(nextNpcSpritesheetFromPath(dbPath),null);
 assert.equal(db.prepare("SELECT count(*) AS n FROM workflow_tasks WHERE status='completed'").get().n,8);
});

test('pixel-only creates one native call; lost publication proof pauses chain without repeating generation',async t=>{
 const payload={...request,variants:['pixel']};
 const {dbPath,db}=fixture(t,payload);let calls=0;
 const args={dbPath,taskId:id('n'),officialRequestId:oid,pds:pdsFor(payload,'n',{publish:false}),
  renderSpriteSheet:async input=>{assert.equal(input.variant,'pixel');calls++;return packed;},packSheet:async b=>b};
 assert.equal((await runNpcSpritesheetFromPath(args)).state,'requires_reconciliation');
 assert.equal((await runNpcSpritesheetFromPath(args)).state,'not_claimable');
 assert.equal(calls,1);assert.equal(nextNpcSpritesheetFromPath(dbPath),null);
 assert.equal(db.prepare('SELECT status FROM workflow_tasks WHERE task_id=?').get(id('n')).status,'running');
});

test('existing directional original fallback remains a valid atlas source',async t=>{
 const payload={...request,variants:['quarter']};
 const {dbPath}=fixture(t,payload);
 let calls=0;
 const result=await runNpcSpritesheetFromPath({dbPath,taskId:id('n'),officialRequestId:oid,pds:pdsFor(payload,'n',{stage:'original'}),
  renderSpriteSheet:async()=>{calls++;return packed;},packSheet:async b=>b});
 assert.equal(result.state,'completed');assert.equal(calls,1);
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

test('existing image port uses claim-scoped exact read, binary asset, and publish routes',async()=>{
 const calls=[];
 const pds=localPorts({transport:async x=>{calls.push(x);return {enabled:true,schemaVersion:'workflow.npc-spritesheet-write.v1'};}});
 const claim={taskId:id('n')};
 assert.equal(await pds.capability(undefined,npcSpritesheetOperation),true);
 await pds.readNpcSpritesheet(claim);await pds.readNpcSpritesheetAsset(claim);await pds.publishNpcSpritesheet(claim,refSha,[]);
 assert.deepEqual(calls.map(({method,path,body})=>({method,path,body})),[
  {method:'GET',path:npcSpritesheetPath,body:undefined},{method:'POST',path:npcSpritesheetPath+'/read',body:{claim}},
  {method:'POST',path:npcSpritesheetPath+'/asset',body:{claim}},{method:'POST',path:npcSpritesheetPath,body:{claim,referenceSha256:refSha,artifacts:[]}}]);
 assert.equal(calls[2].propAsset,true);
});

test('readiness file matches PDS feature proof and uses a private atomic marker',t=>{
 const d=realpathSync(mkdtempSync(join(tmpdir(),'sprite-ready-'))),p=join(d,'npc-spritesheet-ready.json');
 const worker=startSpriteSheetReadiness(d,{clock:()=>1234,ffmpeg:process.execPath});
 t.after(()=>{worker.close();rmSync(d,{recursive:true,force:true});});
 worker.setReady(true);
 assert.equal(statSync(p).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(readFileSync(p)),{schemaVersion:'workflow.npc-spritesheet-renderer-ready.v2',provider:'codex-native-imagegen',checkedAt:1234});
 worker.setReady(false);
 assert.throws(()=>statSync(p),{code:'ENOENT'});
});
