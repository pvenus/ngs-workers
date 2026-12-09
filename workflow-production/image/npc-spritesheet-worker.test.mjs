import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {nextNpcSpritesheetFromPath,npcSpritesheetOperation,nextNpcSpriteSheetFromPath,runNpcSpritesheetFromPath,runNpcSpritePrepare,runNpcSpriteSheet,spriteDirections} from './npc-spritesheet-worker.mjs';
import {packSpriteRgba,translateSpriteRgba,cutSpriteRgba,translateFrameRgba,npcSheetGeometry,legacySheetGeometry,nativeGrid,cutSpritesheet,pngSheetShape,v2vSheetGeometry} from '../postprocess/npc-spritesheet-layout.mjs';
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
   result_ref TEXT,task_input TEXT,depends_on_task_id TEXT,depends_on_task_id_2 TEXT);`);
 const body=canonical(payload);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,'npc.animation.spritesheet','binari',?,?,?,NULL)")
  .run(oid,payload.schemaVersion,body,sha(body));
 const add=db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id,depends_on_task_id_2) VALUES(?,?,?,?,?,'pending',?,?,?)");
 const {selectedDirection,replaceItemId,expectedFrameSha256,...production}=payload;
 for(const direction of selectedDirection?[selectedDirection]:spriteDirections)for(const variant of payload.variants??['quarter']){
  const input={...production,direction,variant};
  if(Object.hasOwn(payload,'v2vItemId')){
   const stages=['prepare','render-sheet','upscale-sheet','assemble'];
   stages.forEach((stage,i)=>add.run(id(direction,variant,stage),oid,key(direction,variant,stage),'npc.animation.spritesheet.'+stage,
     ['postprocess','image','upscale','postprocess'][i],canonical(input),i?id(direction,variant,stages[i-1]):null,null));

  }else for(const finish of (split?(variant==='pixel'?[false,'pixel','split']:[false,'split']):[false,true])){
   add.run(id(direction,variant,finish),oid,key(direction,variant,finish),finish?'npc.animation.spritesheet.'+(finish===true?'postprocess':finish):npcSpritesheetOperation,
    finish?'postprocess':'image',canonical(input),finish?id(direction,variant,finish==='split'&&variant==='pixel'?'pixel':false):null,null);
  }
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

import {runNpcSpriteSheetUpscale} from '../upscale/upscale-worker.mjs';
function v2vFixture(t,count,{replace=true}={}){
 const {variants,motionPrompt,...source}=request,payload={...source,v2vItemId:'v2v.walk',v2vFrameCount:count};
 const target=replace?'request.official.'+'3'.repeat(64):oid;
 const {dbPath,d,db}=fixture(t,replace?{...payload,selectedDirection:'nw',replaceItemId:target,expectedFrameSha256:['b'.repeat(64)]}:payload,true),checkpointRoot=join(d,'checkpoint');
 const available=Array.from({length:count},(_,i)=>{const frame=placeholder(24,18);frame[60]=i;return frame;});
 const indices=Array.from({length:count},(_,i)=>i*5),calls=[];
 const v2vFrames=available.map((f,i)=>({index:indices[i],sha256:sha(f),width:24,height:18}));
 const inputPds={readNpcSpritesheet:async claim=>{
  assert.equal(claim.taskId,id('nw','quarter','prepare'));
  return {...payload,direction:'nw',variants:['quarter'],referenceSha256:refSha,
   reference:{referencePath:'npcs/npc.seojin/assets/portraits/center.png',sha256:refSha,direction:'center',stage:'original'},v2vFrames};
 },readNpcSpritesheetAsset:async(claim,signal,index)=>{
  assert.equal(claim.taskId,id('nw','quarter','prepare'));
  return index===undefined?reference:available[indices.indexOf(index)];
 }};
 const base=v2vSheetGeometry(1,count),geometry=v2vSheetGeometry(2,count);
 const guide=placeholder(base.width,base.height),raw=Buffer.from(guide),scaled=placeholder(geometry.width,geometry.height);raw[60]=47;
 const opts={dbPath,officialRequestId:oid,checkpointRoot};
 const prepare=()=>runNpcSpritePrepare({...opts,taskId:id('nw','quarter','prepare'),pds:inputPds,
  packV2v:async (frames,options)=>{assert.deepEqual(frames,available);assert.equal(options.frameCount,count);return guide;}});
 const render=(fn=async input=>{
  calls.push('image');assert.equal(input.motionReference.sha256,sha(guide));
  assert.equal(input.reference.sha256,refSha);assert.equal(input.referenceDirection,'center');
  assert.equal(input.v2vFrameCount,count);assert.ok(!('motionHalf' in input));return raw;
 })=>runNpcSpriteSheet({...opts,taskId:id('nw','quarter','render-sheet'),renderSpriteSheet:fn,
  verifySheet:async bytes=>pngSheetShape(bytes)});
 const scale=(fn=async job=>{
  calls.push('upscale');assert.deepEqual(job.frames,[raw]);assert.deepEqual([job.width,job.height,job.outputWidth,job.outputHeight],[base.width,base.height,geometry.width,geometry.height]);
  return [scaled];
 })=>runNpcSpriteSheetUpscale({...opts,taskId:id('nw','quarter','upscale-sheet'),renderNpc:fn,verifySheet:async bytes=>pngSheetShape(bytes)});
 const assemble=()=>runSpritePostprocess({...opts,taskId:id('nw','quarter','assemble'),stage:'assemble',
  cut:async (bytes,options)=>{
   const size=pngSheetShape(bytes).width;
   assert.ok(size===geometry.width||!replace&&size===base.width);
   assert.deepEqual(bytes,size===geometry.width?scaled:raw);
   assert.deepEqual(options.geometry,size===geometry.width?geometry:base);
   assert.equal(options.squareFrames,undefined);
   const side=size/geometry.columns;
   return Array(count).fill(placeholder(side,side));},
  pds:{publish:async (claim,digest,artifact)=>{
   assert.equal(digest,refSha);assert.equal(claim.taskId,id('nw','quarter','assemble'));
   assert.equal(artifact.frames.length,count);assert.equal(artifact.sourceWidth,geometry.width);assert.equal(artifact.sourceHeight,geometry.height);
   assert.equal(artifact.sourceSheet.sha256,sha(raw));
   assert.equal(Buffer.from(artifact.sourceSheet.base64,'base64').compare(raw),0);
   if(replace)assert.equal(artifact.sourceFrames,undefined);
   else{
    assert.equal(artifact.sourceFrames.length,count);
    assert.deepEqual(pngSheetShape(Buffer.from(artifact.sourceFrames[0].base64,'base64')),
      {width:base.width/base.columns,height:base.height/base.rows});
   }

   return {ok:true,resultRef:`binari/npcs/npc.seojin/spritesheets/${target}/nw/quarter/metadata.json`};
  }}});
 return {dbPath,db,checkpointRoot,calls,prepare,render,scale,assemble};
}
for(const count of [9,12,16])test('V2V '+count+': one image, one 2x whole-sheet upscale, two outputs published atomically',async t=>{
 const {dbPath,db,checkpointRoot,calls,prepare,render,scale,assemble}=v2vFixture(t,count);
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workflow_tasks WHERE worker_type='image'").get().count,1);
 assert.equal(db.prepare("SELECT COUNT(*) AS count FROM workflow_tasks WHERE worker_type='upscale'").get().count,1);
 assert.equal(nextNpcSpriteSheetFromPath(dbPath),null);
 assert.equal((await render()).state,'not_claimable');assert.equal((await scale()).state,'not_claimable');
 assert.equal((await prepare()).state,'completed');
 assert.ok(nextNpcSpriteSheetFromPath(dbPath));
 assert.equal((await render()).state,'completed');
 assert.equal((await assemble()).state,'not_claimable');
 assert.equal((await scale()).state,'completed');
 assert.equal((await scale()).state,'not_claimable');
 assert.equal((await assemble()).state,'completed');
 assert.deepEqual(calls,['image','upscale']);
 assert.throws(()=>statSync(join(checkpointRoot,oid)),{code:'ENOENT'});
});
for(const count of [9,12,16])test('V2V '+count+': new publication passes independent exact 1x and 2x frames',async t=>{
 const {prepare,render,scale,assemble,calls}=v2vFixture(t,count,{replace:false});
 assert.equal((await prepare()).state,'completed'); assert.equal((await render()).state,'completed');
 assert.equal((await scale()).state,'completed'); assert.equal((await assemble()).state,'completed');
 assert.deepEqual(calls,['image','upscale']);
});
test('invalid sheet reports output-unverified and retains the prepared guide',async t=>{
 const {db,prepare,render,scale}=v2vFixture(t,12);
 assert.equal((await prepare()).state,'completed');
 const result=await render(async()=>Buffer.from('not a PNG'));
 assert.equal(result.state,'failed');assert.equal(result.code,'NPC_SPRITESHEET_PNG_INVALID');
 const row=db.prepare("SELECT blocked_detail FROM workflow_tasks WHERE task_id=?").get(id('nw','quarter','render-sheet'));
 assert.match(row.blocked_detail,/^[0-9]+:output_unverified$/u);
 assert.equal((await scale()).state,'not_claimable');
});
test('completed render remains pinned if upscale fails',async t=>{
 const {checkpointRoot,calls,prepare,render,scale,assemble}=v2vFixture(t,9);
 assert.equal((await prepare()).state,'completed');assert.equal((await render()).state,'completed');
 assert.equal((await scale(async()=>{throw Error('NPC_SPRITESHEET_UPSCALE_OUTPUT_INVALID');})).state,'failed');
 assert.equal((await assemble()).state,'not_claimable');
 assert.ok(statSync(join(checkpointRoot,oid,id('nw','quarter','render-sheet'),'raw.png')).isFile());
 assert.deepEqual(calls,['image']);
});

test('Sprite frame transform scales axes independently on an unchanged transparent canvas',()=>{
 const w=8,h=8,raw=Buffer.alloc(w*h*4);
 for(let y=2;y<6;y++)for(let x=3;x<5;x++)raw.writeUInt32LE(0xffA35719,(y*w+x)*4);
 const original=Buffer.from(raw);
 const render=(scaleX,scaleY,nearest=true)=>translateFrameRgba(raw,w,h,{x:0,y:0,scaleX,scaleY,nearest});
 const out=render(200,50);
 assert.equal(out.length,raw.length);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)
  assert.equal(out[(y*w+x)*4+3],x>=2&&x<6&&y>=3&&y<5?255:0);
 const soft=render(175,80,false);
 assert(soft.some((value,i)=>i%4===3&&value>0&&value<255));
 for(let i=0;i<soft.length;i+=4)if(soft[i+3])assert.deepEqual([...soft.subarray(i,i+3)],[0x19,0x57,0xA3]);
 assert.deepEqual(raw,original);
 assert.deepEqual(render(100,100),original);
 assert.throws(()=>render(10,100),/EDIT_INPUT_INVALID/);
});

test('Apply reads the exact published frame, resamples scale-only edits once and never touches unchanged frames',async()=>{
 const {spriteEditPorts}=await import('../postprocess/npc-spritesheet-postprocess.mjs');
 const original=placeholder(512,512),final=Buffer.from(original);final[50]=1;
 const digest=sha(original),outputs=[];
 const port=spriteEditPorts({
  fetchLocal:async ({path,body})=>{
   if(path.endsWith('/read'))return {width:512,height:512};
   if(path.endsWith('/asset')){assert.equal(body.index,1);return original;}
   outputs.push(body.artifact);return {ok:true};
  },
  translate:async(bytes,transform)=>{
   assert.equal(bytes,original);
   assert.deepEqual(transform,{x:0,y:0,scaleX:150,scaleY:70,nearest:false});
   return final;
  },
 });
 await port.updateExactMetadata({},{target:{path:'npc.seojin/spritesheets/'+oid+'/s/quarter/frames'},
  content:{basis:[digest,digest],frames:[{index:0,x:0,y:0},{index:1,x:0,y:0,scaleX:150,scaleY:70}]}},undefined,'position');
 assert.deepEqual(outputs,[{frames:[{index:1,sha256:sha(final),bytes:final.length,base64:final.toString('base64')}]}]);
});
