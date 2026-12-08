import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {nextNpcSpritesheetFromPath,npcSpritesheetOperation,runNpcSpritesheetFromPath,spriteDirections} from './npc-spritesheet-worker.mjs';
import {packSpriteRgba,translateSpriteRgba,cutSpriteRgba,translateFrameRgba,npcSheetGeometry,legacySheetGeometry,nativeGrid,cutSpritesheet,pngSheetShape,packV2vReferenceSheet,normalizeV2vOutput} from '../postprocess/npc-spritesheet-layout.mjs';
import {startSpriteSheetReadiness} from './npc-spritesheet-ready.mjs';
import {localPorts,npcSpritesheetPath} from './local-ports.mjs';

const oid='request.official.'+'a'.repeat(64);
const key=(d,v,finish=false)=>'npc_spritesheet_'+d+'_'+v+(finish===true?'_postprocess':finish?'_'+finish:'');
const id=(...args)=>'workflow.task.'+sha(canonical([oid,key(...args)]));
const request={schemaVersion:'ngs.npc-animation-spritesheet.v1',projectId:'binari',npcId:'npc.seojin',name:'강공격',portraitName:'standard-combat',
 variants:['quarter','pixel'],motionPrompt:'큰 검을 휘두르고 회수하는 제자리 동작'};
function fixture(t,payload=request,split=false){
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
 for(const direction of spriteDirections)for(const variant of payload.variants??['quarter'])for(const finish of ('v2vItemId' in payload?[false,'upscale']:split?(variant==='pixel'?[false,'pixel','split']:[false,'split']):[false,true])){
  add.run(id(direction,variant,finish),oid,key(direction,variant,finish),finish?'npc.animation.spritesheet.'+(finish===true?'postprocess':finish):npcSpritesheetOperation,
   finish==='upscale'?'upscale':finish?'postprocess':'image',canonical({...payload,direction,variant}),finish?id(direction,variant,finish==='split'&&variant==='pixel'?'pixel':false):null);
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
const legacyPacked=placeholder(legacySheetGeometry.width,legacySheetGeometry.height);
import {nextSpritePostprocess,runSpritePostprocess} from '../postprocess/npc-spritesheet-postprocess.mjs';
import {createNpcSpriteUpscale} from '../upscale/npc-spritesheet-upscale.mjs';
import {publishSpriteScaleLadder} from '../postprocess/sprite-scale-publish.mjs';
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
  renderSpriteSheet:async input=>{assert.equal(input.variant,v);return legacyPacked;}});
 const finish=(dir,v)=>runSpritePostprocess({dbPath,taskId:id(dir,v,true),officialRequestId:oid,checkpointRoot,
  pack:async raw=>{assert.deepEqual(raw,legacyPacked);return legacyPacked;},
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

test('atlas keeps original offsets, touching artwork, and blank cells without judging poses',()=>{
 const {width,height}=legacySheetGeometry;
 const exact=Buffer.alloc(width*height*4);
 for(const [x,y] of [[0,0],[447,23],[448,23],[900,1045],[1343,1055]])exact[(y*width+x)*4+3]=255;
 assert.deepEqual(packSpriteRgba(exact,width,height,legacySheetGeometry),exact);
 const w=672,h=528,raw=Buffer.alloc(w*h*4);
 for(const [x,y] of [[0,0],[20,90],[230,101],[671,527]])raw[(y*w+x)*4+3]=255;
 const normalized=packSpriteRgba(raw,w,h,legacySheetGeometry);
 const alpha=(x,y)=>normalized[(y*width+x)*4+3];
 assert.equal(normalized.length,width*height*4);
 assert.equal(alpha(0,0),255);
 assert.equal(alpha(40,180),255);
 assert.equal(alpha(460,202),255);
 assert.equal(alpha(1343,1055),255);
 assert.equal(alpha(224,325),0);
 assert.equal(alpha(670,650),0);
 assert.deepEqual(pngSheetShape(placeholder(width,height)),{width,height});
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


test('manual atlas moves clip only at their own cell and preserve all other RGBA samples',()=>{
 const {width:w,height:h}=legacySheetGeometry,raw=Buffer.alloc(w*h*4);
 const put=(x,y,c)=>raw.writeUInt32LE(c,(x+y*w)*4);
 put(446,1,0x87654321);put(447,1,0x88776655);put(448,1,0x11223344);put(896,1,0x99aabbcc);
 const offsets=Array.from({length:9},()=>({x:0,y:0}));offsets[0]={x:1,y:0};offsets[1]={x:-1,y:2};
 const out=translateSpriteRgba(raw,w,h,offsets),pixel=(x,y)=>out.readUInt32LE((x+y*w)*4);
 assert.equal(pixel(447,1),0x87654321);
 assert.equal(pixel(448,3),0);
 assert.equal(pixel(896,1),0x99aabbcc);
 assert.equal(pixel(446,1),0);
});

test('pixel and split are independently claimable stages with own-edition prerequisites',async t=>{
 const {dbPath,d,db}=fixture(t,request,true),checkpointRoot=join(d,'checkpoint');
 const seen=[];
 const image=(dir,v)=>runNpcSpritesheetFromPath({dbPath,taskId:id(dir,v),officialRequestId:oid,pds:pdsFor(dir,v),checkpointRoot,renderSpriteSheet:async()=>packed});
 const run=(dir,v,stage)=>runSpritePostprocess({dbPath,taskId:id(dir,v,stage),officialRequestId:oid,stage,checkpointRoot,
  pack:async()=>assert.fail('native sheet must not be resized'),
  renderScale:async input=>{seen.push('pixel');return input.frames;},
  cut:async(b,{geometry})=>{assert.deepEqual(b,packed);assert.deepEqual(geometry,nativeGrid(1792,1344));seen.push('cut');return Array.from({length:16},()=>placeholder(448,336));},
  pds:{publish:async (_claim,_hash,a)=>{
   assert.equal(a.frames.length,16);assert.equal(a.base64,undefined);assert.deepEqual([a.width,a.height,a.sourceWidth,a.sourceHeight],[448,336,1792,1344]);
   return {ok:true,resultRef:`binari/npcs/npc.seojin/spritesheets/${oid}/${dir}/${v}/metadata.json`};
  }}});
 assert.equal((await image('se','pixel')).state,'completed');
 assert.equal((await run('se','pixel','split')).state,'not_claimable');
 assert.equal((await run('se','pixel','pixel')).state,'completed');
 assert.deepEqual(seen,['pixel']);
 assert.equal((await run('se','pixel','split')).state,'completed');
 assert.deepEqual(seen,['pixel','cut']);
 assert.equal((await image('nw','quarter')).state,'completed');
 assert.equal((await run('nw','quarter','split')).state,'completed');
 assert.deepEqual(seen,['pixel','cut','cut']);
 assert.equal(db.prepare("SELECT count(*) AS n FROM workflow_tasks WHERE status='pending'").get().n,35);
});
test('4x3 crop preserves the exact top-left and bottom-right samples of each cell and edits a single image',()=>{
 const {width:w,height:h}=npcSheetGeometry,raw=Buffer.alloc(w*h*4);
 for(let i=0;i<12;i++){
  const x=(i%4)*448,y=Math.floor(i/4)*448;
  raw.writeUInt32LE(0xff000001+i,(y*w+x)*4);
  raw.writeUInt32LE(0xffee0001+i,((y+447)*w+x+447)*4);
 }
 const cut=cutSpriteRgba(raw,w,h);
 for(let i=0;i<12;i++){
  assert.equal(cut[i].readUInt32LE(0),0xff000001+i);
  assert.equal(cut[i].readUInt32LE(cut[i].length-4),0xffee0001+i);
 }
 const shifted=translateFrameRgba(cut[1],448,448,{x:1,y:1});
 assert.equal(shifted.readUInt32LE(0),0);
 assert.equal(shifted.readUInt32LE((448+1)*4),0xff000002);
 assert.equal(cut[0].readUInt32LE(0),0xff000001);
});

test('native 4x4 split copies pixels without resampling and bounds the outer remainder',()=>{
 const w=1539,h=1027,cw=384,ch=256,raw=Buffer.alloc(w*h*4);
 for(let i=0;i<16;i++){
  const x=i%4*cw,y=Math.floor(i/4)*ch;
  raw.writeUInt32LE(0xff000001+i,(y*w+x)*4);
  raw.writeUInt32LE(0xffee0001+i,((y+ch-1)*w+x+cw-1)*4);
 }
 const cut=cutSpriteRgba(raw,w,h,nativeGrid(w,h));
 assert.equal(cut.length,16);
 for(let i=0;i<16;i++){
  assert.equal(cut[i].length,cw*ch*4);
  assert.equal(cut[i].readUInt32LE(0),0xff000001+i);
  assert.equal(cut[i].readUInt32LE(cut[i].length-4),0xffee0001+i);
 }
 assert.equal(translateFrameRgba(cut[15],cw,ch,{x:2,y:1}).readUInt32LE((cw+2)*4),0xff000010);
});

test('sprite PDS diagnostics preserve safe HTTP rejection, uncertainty, and transport loss', async t=>{
 const {createServer}=await import('node:http');
 const {spritePostprocessPorts}=await import('../postprocess/npc-spritesheet-postprocess.mjs');
 let reply=[403,{error:'WORKFLOW_CINEMATIC_DENIED'}];
 const server=createServer((req,res)=>{
  req.resume();req.on('end',()=>{
   if(reply[0]===0){res.destroy();return;}
   res.writeHead(reply[0],{'Content-Type':'application/json'});res.end(JSON.stringify(reply[1]));
  });
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const {publish}=spritePostprocessPorts({port:server.address().port});
 await assert.rejects(publish({},'x',{}),e=>e.message==='NPC_SPRITESHEET_PDS_REJECTED'&&
  e.diagnostic.pdsStatus===403&&e.diagnostic.pdsCode==='WORKFLOW_CINEMATIC_DENIED');
 reply=[503,{error:'WORKFLOW_CINEMATIC_OUTCOME_UNCERTAIN'}];
 await assert.rejects(publish({},'x',{}),e=>e.message==='NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED'&&
  e.diagnostic.pdsStatus===503&&e.diagnostic.pdsCode==='WORKFLOW_CINEMATIC_OUTCOME_UNCERTAIN');
 reply=[409,{error:'untrusted body with user data'}];
 await assert.rejects(publish({},'x',{}),e=>e.message==='NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED'&&
  e.diagnostic.pdsStatus===409&&e.diagnostic.pdsCode==='PDS_UNRECOGNIZED_RESPONSE');
 reply=[0,null];
 await assert.rejects(publish({},'x',{}),{message:'POSTPROCESS_PDS_TRANSPORT'});
});

test('V2V worker pins both references; only its direction can publish 68 assets with restart-safe AI passes',async t=>{
 const {variants,motionPrompt,...source}=request;
 const payload={...source,v2vItemId:'v2v.walk'};
 const {dbPath,d,db}=fixture(t,payload,true),checkpointRoot=join(d,'checkpoint');
 const available=Array.from({length:16},(_,i)=>{
  const frame=placeholder(24,18);frame[60]=i;return frame;
 });
 const indices=Array.from({length:16},(_,i)=>i*5);
 const v2vFrames=available.map((f,i)=>({index:indices[i],sha256:sha(f),width:24,height:18}));
 const inputPds={readNpcSpritesheet:async()=>({...payload,direction:'nw',variants:['quarter'],referenceSha256:refSha,
  reference:{referencePath:'npcs/npc.seojin/assets/portraits/center.png',sha256:refSha,direction:'center',stage:'original'},v2vFrames}),
 readNpcSpritesheetAsset:async(claim,signal,index)=>index===undefined?reference:available[indices.indexOf(index)]};
 const marginByFrame=Array.from({length:16},(_,i)=>({left:.05+i*.001,right:.05,foot:.9}));
 const generated=placeholder(1024,1024),providerNative=placeholder(1254,1254),motionPlate=placeholder(1024,1024);
 motionPlate[60]=77;
 const sent=new Map(),scaleCalls=[];
 let failStage=true,commits=0;
 assert.equal(db.prepare('SELECT COUNT(*) AS count from workflow_tasks').get().count,16);
 const scale=createNpcSpriteUpscale({
  async call(route,{body}){
   if(route.endsWith('/scale-ready'))return {enabled:true,schemaVersion:'workflow.npc-spritesheet-scale-write'};
   assert.equal(body.claim.taskId,id('nw','quarter','upscale'));assert.equal(body.referenceSha256,refSha);
   if(route.endsWith('/scale-stage')){
    const {name,scale,sha256,bytes,base64}=body;
    if(failStage&&scale===4&&name==='frame-0')throw Error('TEST_STAGE_INTERRUPTED');
    assert.equal(sha(Buffer.from(base64,'base64')),sha256);
    assert.equal(Buffer.from(base64,'base64').length,bytes);
    const path=scale+'/'+name;
    if(sent.has(path))assert.equal(sent.get(path),sha256);
    sent.set(path,sha256);
    return {name,scale,sha256,bytes};
   }
   assert.ok(route.endsWith('/scale-commit'));
   assert.equal(sent.size,68);
   assert.deepEqual(body.artifact.scaleLevels.map(({scale,width,frames})=>[scale,width,frames.length]),[[1,256,16],[2,512,16],[4,1024,16],[8,2048,16]]);
   commits++;
   return {ok:true,resultRef:`binari/npcs/npc.seojin/spritesheets/${oid}/nw/quarter/metadata.json`};
  },
  async finalize(raw,margins,ports){
   assert.deepEqual(raw,generated);assert.deepEqual(margins,marginByFrame);
   return publishSpriteScaleLadder(Array(16).fill(placeholder(256,256)),{...ports,makePreview:()=>generated});
  },
 });
 assert.equal(await scale.ready(new AbortController().signal),true);
 const go=dir=>scale.run({dbPath,taskId:id(dir,'quarter','upscale'),officialRequestId:oid,checkpointRoot,
  renderNpc:async ({width,height,outputWidth,outputHeight,frames})=>{
   assert.equal(height,width);assert.equal(outputWidth,width*2);assert.equal(outputHeight,height*2);
   assert.equal(frames.length,16);
   scaleCalls.push(width);
   return Array(16).fill(placeholder(outputWidth,outputHeight));
  }});
 assert.equal((await go('se')).state,'not_claimable');
 const render=await runNpcSpritesheetFromPath({dbPath,taskId:id('nw','quarter'),officialRequestId:oid,checkpointRoot,
  pds:inputPds,packV2v:async frames=>{assert.deepEqual(frames,available);return {png:motionPlate,margins:marginByFrame};},
  normalizeV2v:async raw=>{assert.deepEqual(raw,providerNative);return generated;},
  renderSpriteSheet:async input=>{
   assert.equal(input.motionReference.sha256,sha(motionPlate));
   assert.equal(input.reference.sha256,refSha);
   assert.equal(input.referenceDirection,'center');
   assert.equal(input.direction,'nw');
   assert.equal(input.v2vItemId,payload.v2vItemId);
   assert.equal('motionPrompt' in input,false);
   return providerNative;
  }});
 assert.equal(render.state,'completed');
 assert.equal(nextSpritePostprocess(dbPath,{scale:false}),null);
 assert.equal(scale.next(dbPath).taskId,id('nw','quarter','upscale'));
 assert.equal((await go('nw')).state,'failed');
 assert.deepEqual(scaleCalls,[256,512]);assert.equal(commits,0);
 failStage=false;
 db.prepare("UPDATE workflow_tasks SET updated_at=1 WHERE task_id=?").run(id('nw','quarter','upscale'));
 assert.equal((await go('nw')).state,'completed');
 assert.deepEqual(scaleCalls,[256,512,1024]);assert.equal(commits,1);
 assert.equal(db.prepare("SELECT count(*) AS n FROM workflow_tasks WHERE status='pending'").get().n,14);
 assert.throws(()=>statSync(join(checkpointRoot,oid)),{code:'ENOENT'});
});

test('real FFmpeg motion-sheet packing and 1× PNG frames preserve ordered endpoints',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{statSync(ffmpeg);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const {execFileSync}=await import('node:child_process');
 const encode=(raw,w,h)=>execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-f','rawvideo','-pixel_format','rgba','-video_size',w+'x'+h,'-i','pipe:0','-frames:v','1','-threads','1','-f','image2pipe','-vcodec','png','pipe:1'],{input:raw,maxBuffer:8*1024*1024});
 const decode=raw=>execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:raw,maxBuffer:8*1024*1024});
 const source=Array.from({length:16},(_,i)=>encode(Buffer.from([15*i,17,60,255,15*i,17,60,255]),2,1));
 const cellMiddle=((128*1024+128)*4);
 const {png:plate,margins}=await packV2vReferenceSheet(source);
 assert.equal(margins.length,16);
 assert.ok(margins.every(m=>m.left>=.04&&m.right>=.04));
 assert.deepEqual(pngSheetShape(plate),{width:1024,height:1024});
 const atlas=decode(plate);
 assert.equal(atlas[cellMiddle],0);
 assert.equal(atlas[cellMiddle+(768*1024+768)*4],225);
 const miniature=Buffer.alloc(16*16*4);
 for(let y=0;y<16;y++)for(let x=0;x<16;x++){
  const i=(y*16+x)*4;miniature[i]=(Math.floor(y/4)*4+Math.floor(x/4))*15;miniature[i+3]=255;
 }
 const results=await cutSpritesheet(encode(miniature,16,16),{geometry:nativeGrid(16,16)});
 assert.equal(results.length,16);
 assert.deepEqual(pngSheetShape(results[0]),{width:4,height:4});
 assert.equal(decode(results[0])[0],0);
 assert.equal(decode(results[15])[0],225);
});

test('a provider-native 1254px square becomes an ordered 1024px transparent edit before the scale ladder',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{statSync(ffmpeg);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const {execFileSync}=await import('node:child_process');
 const n=1254,raw=Buffer.alloc(n*n*4);
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  const p=(y*n+x)*4,c=Math.floor(4*y/n)*4+Math.floor(4*x/n);
  const inside=(x*4/n)%1>.17&&(x*4/n)%1<.83&&(y*4/n)%1>.17&&(y*4/n)%1<.83;
  raw[p]=inside?15*c:249;raw[p+1]=inside?17:255;raw[p+3]=inside?255:0;
 }
 const input=execFileSync(ffmpeg,['-v','error','-f','rawvideo','-pixel_format','rgba','-video_size','1254x1254','-i','pipe:0','-frames:v','1','-threads','1','-f','image2pipe','-vcodec','png','pipe:1'],{input:raw,maxBuffer:8*1024*1024});
 const plate=await normalizeV2vOutput(input);
 assert.deepEqual(pngSheetShape(plate),{width:1024,height:1024});
 const frames=await cutSpritesheet(plate,{geometry:nativeGrid(1024,1024)});
 assert.equal(frames.length,16);
 for(let i=0;i<16;i++){
  const f=frames[i];
  assert.deepEqual(pngSheetShape(f),{width:256,height:256});
  const pixel=execFileSync(ffmpeg,['-v','error','-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:f,maxBuffer:8*1024*1024});
  assert.deepEqual([...pixel.subarray(0,4)],[0,0,0,0]);
  const center=4*(256*128+128);
  assert.deepEqual([...pixel.subarray(center,center+4)],[15*i,17,0,255]);
 }
});

test('V2V postprocess refuses a modified motion reference before aligning or publishing',async t=>{
 const {spriteCheckpoint}=await import('./npc-spritesheet-checkpoint.mjs');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'sprite-align-pin-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const checkpointRoot=join(root,'checkpoints');
 const claim={officialRequestId:oid,taskId:id('n','quarter'),payloadSha256:'a'.repeat(64)};
 const input={direction:'n',variant:'quarter',v2vItemId:'v2v.walk'};
 const store=spriteCheckpoint(checkpointRoot), raw=placeholder(1024,1024), ref=Buffer.from(raw);
 ref[60]=18;
 const margins=Array.from({length:16},()=>({left:.06,right:.1,foot:.9}));
 const pin=await store.put(claim,input,refSha,raw,undefined,ref,margins);
 assert.deepEqual((await store.read(claim,input,pin)).marginByFrame,margins);
 assert.deepEqual((await store.read(claim,input,pin)).motionReference,ref);
 ref[60]=19;
 writeFileSync(join(checkpointRoot,oid,claim.taskId,'motion-reference.png'),ref);
 await assert.rejects(store.read(claim,input,pin),/NPC_SPRITESHEET_CHECKPOINT_HASH/);
});

test('old V2V split ledger cannot start a new ImageGen call or run the old split path',async t=>{
 const {variants,motionPrompt,...source}=request;
 const payload={...source,v2vItemId:'v2v.walk'};
 const {dbPath,d,db}=fixture(t,payload,true),checkpointRoot=join(d,'checkpoint');
 db.prepare("DELETE FROM workflow_tasks WHERE task_id=?").run(id('nw','quarter','upscale'));
 const outcome=await runNpcSpritesheetFromPath({dbPath,taskId:id('nw','quarter'),officialRequestId:oid,checkpointRoot,
  pds:{readNpcSpritesheet:()=>assert.fail('retired graph must not reach PDS')},
  renderSpriteSheet:()=>assert.fail('retired graph must not generate')});
 assert.equal(outcome.state,'not_claimable');
});
