import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {crc32,deflateSync} from 'node:zlib';
import {nextNpcAnimationScale,npcAnimationScalePorts,runNpcAnimationScale} from './npc-animation-scale.mjs';
import {createNpcAnimationUpscaler} from '../upscale/npc-animation-scale-render.mjs';
import {createNpcAnimationDownscaler} from '../postprocess/npc-animation-scale-render.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex'),json=v=>JSON.stringify(v);
const oid='request.official.'+'a'.repeat(64),original='request.official.'+'b'.repeat(64),projectId='binari';
const taskKey='npc_animation_scale_se',id='workflow.task.'+hash(json([oid,taskKey]));
const schemaVersion='ngs.npc-animation-scale.v1';
function png(w,h,fill=0){
 const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=6;
 const chunk=(type,b)=>{
  const x=Buffer.concat([Buffer.from(type),b]),a=Buffer.alloc(4),z=Buffer.alloc(4);a.writeUInt32BE(b.length);z.writeUInt32BE(crc32(x));return Buffer.concat([a,x,z]);
 };
 const pixels=Buffer.alloc(h*(4*w+1));
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const start=y*(4*w+1)+1+4*x;
  pixels.set([(x^y^fill)&255,(x*8)&255,(y*32)&255,32+(x+y)%200],start);
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
function fixture(t,mode,pixelPostprocess=false,frameCount=3){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ngs-npc-scale-test-'))),dbPath=join(root,'runs.sqlite');
 writeFileSync(dbPath,'',{mode:0o600});
 const db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,updated_at,reason);
 CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count);`);
 const input={animationId:'animation.'+'b'.repeat(64),direction:'se',expected:{officialRequestId:original,sha256:'f'.repeat(64)},
  npcId:'npc.fixture',pixelPostprocess};
 const {direction,...revision}=input;
 const wire=json({...revision,projectId,schemaVersion}),request='npc.animation.'+(mode==='up'?'upscale':'downscale');
 db.prepare("INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,1,'planned',1,NULL)").run(oid,projectId,request,schemaVersion,wire,hash(wire));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,NULL,'pending',0)").run(id,oid,taskKey,'npc.animation.scale-'+mode,mode==='up'?'animation':'postprocess',json(input));
 const sources=Array.from({length:frameCount},(_,i)=>png(16,12,i));
 const manifest={schemaVersion:'ngs.animation-native-png-sequence.v1',direction,npcId:input.npcId,width:16,height:12,fps:22,frameCount,
  frames:sources.map((bytes,index)=>({index,sha256:hash(bytes),assetId:hash(bytes)+'.png',bytes:bytes.length,mimeType:'image/png'}))};
 const staged=[];
 const ports={
  read:async claim=>{assert.equal(claim.payloadSha256,hash(wire));return {input,manifest};},
  frame:async (claim,index)=>({index,sha256:manifest.frames[index].sha256,base64:sources[index].toString('base64')}),
  stage:async (claim,{index,sha256,base64})=>{
   assert.equal(claim.officialRequestId,oid);assert.equal(claim.taskId,id);assert.ok(Number.isSafeInteger(claim.claimStamp));
   assert.equal(index,staged.length);assert.equal(hash(Buffer.from(base64,'base64')),sha256);
   staged.push({index,sha256,bytes:Buffer.from(base64,'base64').length});return {ok:true,index,sha256};
  },
  publish:async (claim,m)=>{
   assert.deepEqual(m,{width:mode==='up'?32:4,height:mode==='up'?24:3,fps:22,frameCount,frames:staged});
   return {ok:true,resultRef:'npc.animation-scale.'+'1'.repeat(64)};
  }
 };
 return {root,db,info:{dbPath,officialRequestId:oid,taskId:id,mode,ports,signal:new AbortController().signal},sources,manifest,staged,pixelPostprocess};
}
for(const [mode,pixel] of [['up',false],['down',false],['down',true]])test('formal exact PNG scale pipeline '+mode+'/'+pixel,async t=>{
 const f=fixture(t,mode,pixel);
 assert.deepEqual({...nextNpcAnimationScale(f.info.dbPath,mode)},{officialRequestId:oid,taskId:id});
 const out=await runNpcAnimationScale({...f.info,render:async job=>{
  assert.deepEqual(job.frames,f.sources);assert.equal(job.pixelPostprocess,pixel);
  return job.frames.map((_,i)=>png(job.outputWidth,job.outputHeight,i));
 }});
 assert.equal(out.state,'handed_off',JSON.stringify(out));assert.equal(f.staged.length,3);
 assert.equal(f.db.prepare('SELECT status FROM workflow_tasks').get().status,'running','only PDS records completion');
});
test('corrupted staged-source bytes fail before model or write; lost final acknowledgment never overwrites PDS state',async t=>{
 const f=fixture(t,'down');
 f.info.ports.frame=async(_,index)=>({index,sha256:f.manifest.frames[index].sha256,base64:Buffer.alloc(f.sources[index].length).toString('base64')});
 const out=await runNpcAnimationScale({...f.info,render:()=>assert.fail('no model after invalid source')});
 assert.equal(out.code,'NPC_ANIMATION_SCALE_FRAME_INVALID');assert.equal(out.state,'failed');assert.equal(f.staged.length,0);
 const g=fixture(t,'up');
 g.info.ports.publish=async()=>{g.db.prepare("UPDATE workflow_tasks SET status='completed'").run();throw Error('lost ACK');};
 const sent=await runNpcAnimationScale({...g.info,render:async({frames,outputWidth,outputHeight})=>frames.map(()=>png(outputWidth,outputHeight))});
 assert.equal(sent.state,'requires_reconciliation');
 assert.equal(g.db.prepare('SELECT status FROM workflow_tasks').get().status,'completed');
});
test('transport uses the fixed claim-bound worker endpoints',async()=>{
 const seen=[],ports=npcAnimationScalePorts(async (path,options)=>{
  seen.push([path,options.body]);return {enabled:true,schemaVersion};
 });
 assert.equal(await ports.ready(),true);
 const claim={taskId:id};await ports.read(claim);await ports.frame(claim,3);
 await ports.stage(claim,{index:3,sha256:'e'.repeat(64),base64:'fixture'});
 await ports.publish(claim,{frameCount:1});
 assert.deepEqual(seen.map(([path])=>path.split('/').at(-1)),['capability','read','frame','stage','publish']);
 assert.deepEqual(seen[2][1],{claim,index:3});
});

const python=process.env.NGS_NPC_SCALE_TEST_PYTHON;
test('configured Pillow helpers produce exact quarter, pixel and SeedVR2-upscaled output sizes while retaining alpha',{skip:!python},async t=>{
 const f=fixture(t,'down');
 const config=join(f.root,'config.json');writeFileSync(config,json({FRAME_ALPHA_PYTHON:python}));
 const render=await createNpcAnimationDownscaler(config);
 const signal=f.info.signal,base={frames:f.sources,width:16,height:12,outputWidth:4,outputHeight:3,signal};
 const plain=await render({...base,pixelPostprocess:false}),pixel=await render({...base,pixelPostprocess:true});
 const up=createNpcAnimationUpscaler(python,async({output,profile})=>{
  assert.equal(profile,'npc-scale');assert.equal(output.width,128);assert.equal(output.height,128);assert.equal(output.frames.length,8);
  assert.equal(output.frames[0][25],2,'model accepts prepared RGB');
  return {width:256,height:256,frames:output.frames.map((_,i)=>png(256,256,i))};
 });
 const scaled=await up({...base,outputWidth:32,outputHeight:24});
 const cmd=`import sys,io,json,base64
from PIL import Image
results=[]
for b in json.load(sys.stdin):
 im=Image.open(io.BytesIO(base64.b64decode(b))).convert("RGBA")
 results.append([list(im.size),list(im.getchannel("A").getdata())])
print(json.dumps(results))`;
 const check=spawnSync(python,['-I','-B','-c',cmd],{input:json([...plain,...pixel,...scaled].map(b=>b.toString('base64'))),encoding:'utf8'});
 assert.equal(check.status,0,check.stderr);
 const shapes=JSON.parse(check.stdout);
 assert.ok(shapes.slice(0,6).every(([size])=>json(size)===json([4,3])));
 assert.ok(shapes.slice(6).every(([size])=>json(size)===json([32,24])));
 assert.deepEqual(shapes.slice(0,3),shapes.slice(3,6),'pixel palette keeps downscaled alpha exactly');
 assert.ok(shapes[6][1].some(a=>a>0&&a<255),'source alpha survived the RGB model');
});
