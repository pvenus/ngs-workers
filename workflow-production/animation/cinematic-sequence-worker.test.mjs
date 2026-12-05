import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32,deflateSync} from 'node:zlib';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {chooseCinematicSequence,executeCinematicSequence,cinematicSequencePorts,sequenceKey,sequenceSchema,sequenceTaskType,sequenceType,validSequencePlayback} from './cinematic-sequence-worker.mjs';
import {createAnimationModelSwitch} from './i2v-model-switch.mjs';

const officialRequestId='request.official.'+'3'.repeat(64);
const taskId='workflow.task.'+sha(canonical([officialRequestId,sequenceKey]));
const resultRef='binari/cinematics/sequences/'+officialRequestId+'/manifest.json',job={officialRequestId,taskId};
const pack=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b;};
function chunk(type,data){
 const body=Buffer.concat([Buffer.from(type),data]);return Buffer.concat([pack(data.length),body,pack(crc32(body))]);
}
function still(i,{w=128,h=128,rgba=false}={}){
 const head=Buffer.concat([pack(w),pack(h),Buffer.from([8,rgba?6:2,0,0,0])]);
 const stride=w*(rgba?4:3)+1;
 const raw=Buffer.alloc(stride*h);
 // Background stays green; one different native byte per frame. Ancillary PNG
 // content proves that no decoding/re-encoding occurred before publication.
 for(let y=0;y<h;y++)for(let x=1;x<stride;x++)raw[y*stride+x]=(x%3===0?60:x%3===2?182:i);
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),
  chunk('tEXt',Buffer.from('Native\0'+i)),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
const source=still(143);
const playback={durationFrames:120,speedCurve:[{frame:0,rate:0.5},{frame:32,rate:0},{frame:64,rate:1.5}],
 cameraCurve:[{frame:0,zoom:1,x:0.25,y:0.5},{frame:98,zoom:2.15,x:0.9,y:0.25}]};
const input={sourceSha256:sha(source),motionPrompt:'Low torchlight glimmers against the stone.',playback};
const payload=canonical({schemaVersion:sequenceSchema,projectId:'binari',...input});
const raw={width:128,height:128,fps:24,frames:Array.from({length:45},(_,i)=>still(i))};
const wide={width:512,height:256,fps:24,frames:Array.from({length:45},(_,i)=>still(i,{w:512,h:256}))};
function fixture(t,{legacy=false}={}){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cinematic-sequence-stage-')));
 const path=join(root,'plan.sqlite');writeFileSync(path,'',{mode:0o600});
 const db=new DatabaseSync(path);t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,updated_at,reason);
  CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count);`);
 db.prepare("INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,1,'planned',1,NULL)").run(officialRequestId,'binari',
  legacy?'cinematic.generate':sequenceType,legacy?'ngs.cinematic-generate.v1':sequenceSchema,payload,sha(payload));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,NULL,'pending',0)").run(taskId,officialRequestId,
  legacy?'cinematic_render':sequenceKey,legacy?'cinematic.generate.render':sequenceTaskType,'animation',canonical(input));
 const state=()=>db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=?').get(taskId);
 const f={path,root,db,state,frames:new Map(),invocations:0,released:false,published:[],cleaned:false};
 let pinnedClaim;
 f.ports={
  async read(claim){
   assert.equal(state().status,'running');assert.equal(claim.payloadSha256,sha(payload));
   assert.deepEqual(claim,{...job,projectId:'binari',payloadSha256:sha(payload),claimStamp:claim.claimStamp});
   pinnedClaim=claim;return input;
  },
  async asset(claim){assert.equal(claim,pinnedClaim);return source;},
  async stage(claim,row){
   assert.equal(claim,pinnedClaim);assert.equal(state().status,'running');
   assert.deepEqual(Object.keys(row).sort(),['base64','bytes','index','sha256']);
   assert.deepEqual(Buffer.from(row.base64,'base64'),wide.frames[row.index]);
   assert.equal(row.sha256,sha(wide.frames[row.index]));assert.equal(row.bytes,wide.frames[row.index].length);
   if(f.frames.has(row.index))assert.deepEqual(row,f.frames.get(row.index));else f.frames.set(row.index,row);
   return {ok:true,index:row.index,sha256:row.sha256};
  },
  async publish(claim,manifest){
   assert.equal(claim,pinnedClaim);assert.equal(f.frames.size,45);assert.equal(state().status,'running');
   f.published.push(manifest);return {ok:true,resultRef};
  },
 };
 f.renderer={async render(job){
  assert.ok(f.released);f.invocations++;assert.deepEqual(job.source,source);
  assert.equal(job.motionPrompt,input.motionPrompt);
  assert.ok(!Object.hasOwn(job,'playback'));
  assert.equal(job.framing,'cinematic-wide-2x1');
  return wide;
 }};
 f.slot=createAnimationModelSwitch({async shutdown(){f.released=true;return true;}},f.renderer);
 f.run=signal=>executeCinematicSequence(db,job,signal??new AbortController().signal,{ports:f.ports,runI2V:job=>f.slot.runI2V(job),
  makeDir:async()=>root,cleanup:async()=>{f.cleaned=true;}});
 return f;
}

test('official v2 uses exact native PNG bytes, native frame order and an editing-only playback manifest, not MP4',async t=>{
 const f=fixture(t);
 assert.deepEqual({...chooseCinematicSequence(f.path)},job);
 const result=await f.run();
 assert.deepEqual(result,{state:'completed',taskId,resultRef,frameCount:45});
 assert.equal(f.invocations,1);assert.equal(f.cleaned,true);
 const [m]=f.published;
 assert.deepEqual(m,{schemaVersion:'ngs.cinematic-sequence-result.v1',projectId:'binari',officialRequestId,sourceSha256:input.sourceSha256,
  width:512,height:256,masterFps:24,frameCount:45,
  frames:wide.frames.map((b,index)=>({index,sha256:sha(b),bytes:b.length})),playback});
 assert.equal(m.playback.durationFrames,120);
 assert.deepEqual([...f.frames.keys()],Array.from({length:45},(_,i)=>i));
 assert.equal(f.state().result_ref,resultRef);assert.equal(f.state().status,'completed');
 assert.equal((await f.run()).state,'stale');assert.equal(chooseCinematicSequence(f.path),null);
});
test('v1 render lane is untouched and v2 refuses incorrect finite ranges, unordered or extra keyframes',async t=>{
 const f=fixture(t,{legacy:true});
 assert.equal(chooseCinematicSequence(f.path),null);
 assert.equal((await f.run()).state,'stale');
 assert.equal(validSequencePlayback(playback),true);
 for(const bad of [{...playback,durationFrames:0},{...playback,durationFrames:1441},{...playback,durationFrames:2}, {...playback,encode:true},
  {...playback,speedCurve:new Array(2)}, {...playback,speedCurve:[{frame:1,rate:1}]}, {...playback,speedCurve:[{frame:0,rate:NaN}]},
  {...playback,speedCurve:[{frame:0,rate:0},{frame:0,rate:1}]}, {...playback,speedCurve:[{frame:0,rate:4.01}]},
  {...playback,cameraCurve:[{frame:0,zoom:3,x:1.01,y:1}]}, {...playback,cameraCurve:[{frame:0,zoom:0.99,x:1,y:1}]}])
  assert.equal(validSequencePlayback(bad),false,JSON.stringify(bad));
});
test('exact active claim can retry a lost frame or publish ACK with identical bytes, without a second Wan render',async t=>{
 const f=fixture(t),stage=f.ports.stage,publish=f.ports.publish;
 let staged=0,finalized=0;
 f.ports.stage=async(...args)=>{const ack=await stage(...args);if(args[1].index===3&&++staged===1)throw Error('lost ACK');return ack;};
 f.ports.publish=async(...args)=>{const ack=await publish(...args);if(++finalized===1)throw Error('lost ACK');return ack;};
 assert.equal((await f.run()).state,'completed');
 assert.equal(f.invocations,1);assert.equal(staged,2);assert.equal(finalized,2);
 assert.deepEqual(f.published[0],f.published[1]);
});
test('wrong result refs, superseded claims, and exhausted publication retries never trigger a new model attempt',async t=>{
 for(const mode of ['after-prefix','wrong-ack','unresolved-publish','known-refusal']){
  const f=fixture(t),stage=f.ports.stage;let publishN=0,stageN=0;
  if(mode==='after-prefix')f.ports.stage=async(...args)=>{
   const ack=await stage(...args);
   if(ack.index===10)f.db.prepare("UPDATE workflow_runs SET reason='withdrawn'").run();
   return ack;
  };
  if(mode==='known-refusal')f.ports.stage=async()=>{stageN++;throw Error('ANIMATION_PDS_HTTP_403');};
  f.ports.publish=async()=>{
   publishN++;
   if(mode==='unresolved-publish')throw Error('lost ACK');
   return {ok:true,resultRef:'unrelated.json'};
  };
  assert.equal((await f.run()).state,'requires_reconciliation',mode);
  assert.equal(f.state().status,'running',mode);
  assert.equal(f.state().result_ref,null,mode);
  assert.equal(chooseCinematicSequence(f.path),null,mode);
  assert.equal((await f.run()).state,'stale',mode);
  assert.equal(f.invocations,1,mode);
  assert.equal(publishN,mode==='after-prefix'||mode==='known-refusal'?0:mode==='wrong-ack'?1:2);
  if(mode==='known-refusal')assert.equal(stageN,1);
 }
});
test('wrong pin, mismatched curve, invalid PNG, and an unknown renderer stop cannot stage any frame',async t=>{
 for(const mode of ['source','curve','frame-count','transparent','wrong-aspect','stop']){
  const f=fixture(t);
  if(mode==='source')f.ports.asset=async()=>still(144);
  if(mode==='curve')f.ports.read=async()=>({...input,playback:{...playback,durationFrames:300}});
  if(mode==='frame-count')f.renderer.render=async()=>({...wide,frames:wide.frames.slice(1)});
  if(mode==='transparent')f.renderer.render=async()=>({...wide,frames:[...wide.frames.slice(0,-1),still(2,{w:512,h:256,rgba:true})]});
  if(mode==='wrong-aspect')f.renderer.render=async()=>raw;
  if(mode==='stop')f.renderer.render=async()=>{throw Error('MODEL_STOP_UNKNOWN');};
  const result=await f.run();
  assert.equal(result.state,mode==='stop'?'requires_reconciliation':'failed',mode);
  assert.equal(f.frames.size,0);assert.equal(f.published.length,0);assert.equal(f.cleaned,mode!=='stop'&&!['source','curve'].includes(mode));
  if(mode==='stop'){assert.equal(result.rendererStop,'unknown');assert.throws(()=>f.slot.enterWan(),/ANIMATION_MODEL_OWNERSHIP_UNKNOWN/);}
 }
});
test('v2 capability and wire paths cannot invoke the legacy or prop endpoints',async()=>{
 const calls=[];const p=cinematicSequencePorts(async(route,options)=>{calls.push([route,options]);return {enabled:true,schemaVersion:'workflow.cinematic-sequence-write.v1'};});
 assert.equal(await p.ready(),true);
 await p.read(job);await p.asset(job);await p.stage(job,{});await p.publish(job,{});
 assert.deepEqual(calls.map(v=>v[0]),['','/read','/asset','/frame',''].map(s=>'/v1/cinematics/ownership/workflow-sequence'+s));
 assert.ok(calls[2][1].binary);
 assert.ok(calls[1][1].maxJsonBytes>4096);
});

for(const scenario of ['success','missing_upscaler','bad_upscale','confirmed_failure','unknown_failure','pixel_failure','bad_pixel_geometry','missing_pixel_correction'])
test('background-only postprocess: '+scenario,async t=>{
 const {db,path,root}=fixture(t);
 const assets={cinematic:source,pixel:still(140)};
 const references=Object.fromEntries(Object.entries(assets).map(([k,v])=>[k,sha(v)]));
 const type='background.animation.workflow',schema='ngs.background-animation-workflow.v1';
 const backgroundSha256=references.pixel;
 const body=canonical({projectId:'binari',schemaVersion:schema,references,backgroundSha256,
  motionPrompt:input.motionPrompt,playback});
 db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,schema,body,sha(body));
 db.prepare('DELETE FROM workflow_tasks').run();
 const byTask=new Map();
 for(const [variant,sourceSha256] of Object.entries(references)){
  const key='background_animation_'+variant,id='workflow.task.'+sha(canonical([officialRequestId,key]));
  const wireInput={sourceSha256,playback,motionPrompt:input.motionPrompt};
  db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,NULL,'pending',0)").run(id,officialRequestId,key,type,'animation',
   canonical({...wireInput,backgroundSha256,variant}));
  byTask.set(id,{variant,wireInput,id:'request.official.'+sha(canonical([officialRequestId,key]))});
 }
 const rendered=[],published=[],staged=[],upscaled=[],corrected=[];
 const pickedPixel=[...byTask].find(([,v])=>v.variant==='pixel')[0];
 const forcePixel=['pixel_failure','bad_pixel_geometry','missing_pixel_correction'].includes(scenario);
 const upscaleFrames=raw.frames.map((_,i)=>still(i,{w:256,h:256}));
 const correctedFrames=raw.frames.map((_,i)=>still(i+45,{w:256,h:256}));
 for(let i=0;i<2;i++){
  const pick=forcePixel?{taskId:pickedPixel,officialRequestId}:chooseCinematicSequence(path),job=byTask.get(pick.taskId);
  assert.ok(job);
  const out=await executeCinematicSequence(db,pick,new AbortController().signal,{
   ports:{
    read:async claim=>{assert.equal(claim.officialRequestId,officialRequestId);return job.wireInput;},
    asset:async()=>assets[job.variant],
    stage:async(_claim,f)=>{staged.push(f);return {ok:true,index:f.index,sha256:f.sha256};},
    publish:async(_claim,m)=>{published.push(m);return {ok:true,resultRef:'binari/cinematics/sequences/'+job.id+'/manifest.json'};},
   },
   runI2V:async r=>{assert.equal(r.motionPrompt,input.motionPrompt);assert.equal(r.framing,undefined);rendered.push(sha(r.source));return raw;},
   ...(scenario==='missing_upscaler'?{}:{runUpscale:async ({output})=>{
    assert.equal(output,raw);upscaled.push(job.variant);
    if(['confirmed_failure','unknown_failure'].includes(scenario))throw Object.assign(Error('BACKGROUND_SEEDVR2_RENDER_FAILED'),{rendererJoined:scenario==='confirmed_failure'});
    if(scenario==='bad_upscale')return raw;
    return {width:256,height:256,fps:24,frames:upscaleFrames};
   }}),
   ...(scenario==='missing_pixel_correction'?{}:{runPixelCorrection:async ({reference,output})=>{
    assert.equal(job.variant,'pixel');assert.equal(reference,assets.pixel);assert.equal(output.frames,upscaleFrames);
    assert.ok(upscaled.includes('pixel'));corrected.push(job.variant);
    if(scenario==='pixel_failure')throw Error('BACKGROUND_ANIMATION_PIXEL_FAILED');
    if(scenario==='bad_pixel_geometry')return raw;
    return {...output,frames:correctedFrames};
   }}),
   makeDir:async()=>root,cleanup:async()=>{},
  });
  if(scenario!=='success'){
   assert.equal(out.state,scenario==='unknown_failure'?'requires_reconciliation':'failed');
   assert.equal(staged.length,0);assert.equal(published.length,0);
   const noRender=['missing_upscaler','missing_pixel_correction'].includes(scenario);
   assert.equal(rendered.length,noRender?0:1);
   assert.equal(upscaled.length,noRender?0:1);
   assert.equal(corrected.length,['pixel_failure','bad_pixel_geometry'].includes(scenario)?1:0);
   return;
  }
  assert.equal(out.state,'completed');
 }
 assert.deepEqual(new Set(rendered),new Set(Object.values(references)));
 assert.equal(new Set(published.map(m=>m.officialRequestId)).size,2);
 assert.deepEqual(new Set(upscaled),new Set(['cinematic','pixel']));
 assert.equal(staged.length,90);assert.deepEqual(corrected,['pixel']);
 assert.ok(staged.every(f=>f.sha256!==sha(raw.frames[f.index])));
 for(const m of published){
  assert.equal(m.group.requestId,officialRequestId);assert.equal(m.group.backgroundSha256,backgroundSha256);
  assert.equal(m.sourceSha256,references[m.group.variant]);assert.deepEqual(m.playback,playback);
  const pixel=m.group.variant==='pixel',frames=pixel?correctedFrames:upscaleFrames;
  assert.deepEqual(m.frames.map(f=>f.sha256),frames.map(sha));
  assert.deepEqual(m.upscale,{model:'seedvr2-7b-fp16',scale:2,sourceWidth:128,sourceHeight:128,
   ...(pixel?{pixelCorrection:{method:'reference-palette-v1',upscaledFramesSha256:sha(canonical(upscaleFrames.map(sha)))}}:{})});
  assert.equal(m.width,256);assert.equal(m.height,256);
 }
 assert.equal(chooseCinematicSequence(path),null);
});

for(const [qhd,spiritual,native,split] of [[false,false,false],[true,false,false],[true,true,false],[true,false,true],[true,true,true],[true,false,true,true],[true,true,true,true]])test('staged request persists isolated dependencies and publishes only final frames: '+(split?'v4 ':'')+(native?'17/16 ': '8/24 ')+(spiritual?'QHD spiritual':split?'QHD normal':qhd?'QHD pixel':'legacy'),async t=>{
 const {db,path,root}=fixture(t);
 const count=native?17:8,fps=native?16:24;
 const playback={durationFrames:native?17:84,speedCurve:[{frame:0,rate:native?1:1/6}],cameraCurve:[{frame:0,zoom:1,x:.5,y:.5}]};
 const source=qhd?still(18,{w:2560,h:1440}):still(143);
 const wireInput={...input,sourceSha256:sha(source),playback};
 const variant=spiritual?'spiritual':split?'normal':'pixel',sourceSha256=sha(source),backgroundSha256=spiritual?'b'.repeat(64):sourceSha256;
 const refs={[variant]:sourceSha256},type='background.animation.workflow',schema='ngs.background-animation-workflow.'+(split?'v4':spiritual||native?'v3':'v2');
 const body=canonical({schemaVersion:schema,projectId:'binari',backgroundSha256,references:refs,motionPrompt:input.motionPrompt,playback});
 db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,schema,body,sha(body));
 db.prepare('DELETE FROM workflow_tasks').run();
 const pixel=variant==='pixel';
 const chain=[['wan','media.animation.render'],['upscale','media.frames.upscale'],
  ...(pixel?[['pixel_correct','media.frames.pixel-correct']]:[]),['publish','media.sequence.publish']];
 const base='background_animation_'+variant,id='request.official.'+sha(canonical([officialRequestId,base]));
 let dep=null;
 const jobs=chain.map(([stage,op])=>{
  const key=base+'_'+stage,taskId='workflow.task.'+sha(canonical([officialRequestId,key]));
  db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,?,'pending',0)").run(taskId,officialRequestId,key,op,'animation',
   canonical({...wireInput,stage,variant,backgroundSha256}),dep);dep=taskId;
  return {officialRequestId,taskId,stage};
 });
 const stages=[],uploads=[],checkpointRoot=join(root,'checkpoints');
 let final;
 const [w,h]=qhd?[512,288]:[128,128];
 const shortWan={...raw,width:w,height:h,fps,frames:Array.from({length:17},(_,i)=>still(i,{w,h}))};
 const picked=native?shortWan:{...shortWan,frames:shortWan.frames.slice(0,16).filter((_,i)=>i%2===0)};
 const upscale=picked.frames.map((_,i)=>still(i,{w:w*2,h:h*2}));
 const corrected=picked.frames.map((_,i)=>still(i+45,{w,h}));
 const finalized=qhd?still(99,{w:2560,h:1440}):null;
 let finalizedCount=0;
 for(const {stage,...job} of jobs){
  const lane=stage==='wan'?'render':stage==='upscale'?'upscale':'finish';
  const other=lane==='render'?'upscale':'render';
  assert.deepEqual({...chooseCinematicSequence(path,{lane,allowUpscale:lane==='upscale'})},job);
  assert.equal(chooseCinematicSequence(path,{lane:other,allowUpscale:true}),null);
  const wrong=await executeCinematicSequence(db,job,new AbortController().signal,{lane:other});
  assert.equal(wrong.state,'stale');
  const result=await executeCinematicSequence(db,job,new AbortController().signal,{lane,
   ports:{read:async()=>wireInput,asset:async()=>source,
    stage:async(_,f)=>{assert.equal(stage,'publish');uploads.push(f.sha256);return {ok:true,index:f.index,sha256:f.sha256};},
    publish:async(_,manifest)=>{final=manifest;return {ok:true,resultRef:'binari/cinematics/sequences/'+id+'/manifest.json'};}},
   runI2V:async({length,fps:selectedFps,framing})=>{stages.push(stage);assert.equal(length,17);assert.equal(selectedFps,native?16:undefined);assert.equal(framing,undefined);return shortWan;},
   runUpscale:async({output})=>{stages.push(stage);assert.deepEqual(output,picked);return {frames:upscale,width:w*2,height:h*2,fps};},
   runPixelCorrection:async({output,reference,downscale})=>{assert.ok(pixel);stages.push(stage);assert.deepEqual(reference,source);
    assert.equal(downscale,2);assert.deepEqual(output.frames,upscale);return {...output,width:w,height:h,frames:corrected};},
   runQhdResize:async(frame,opts)=>{assert.ok(qhd&&opts.pixel===pixel);assert.deepEqual(frame,(pixel?corrected:upscale)[finalizedCount++]);return finalized;},
   checkpointRoot,makeDir:async()=>root,cleanup:async()=>{},
  });
  assert.equal(result.state,'completed',JSON.stringify(result));
  if(stage!=='publish')assert.match(result.resultRef,/^background\.transient\.[a-f0-9]{64}$/u);
 }
 assert.deepEqual(stages,pixel?['wan','upscale','pixel_correct']:['wan','upscale']);
 assert.deepEqual(uploads,qhd?Array(count).fill(sha(finalized)):corrected.map(sha));
 assert.equal(finalizedCount,qhd?count:0);
 assert.equal(final.group.variant,variant);
 assert.equal(final.masterFps,fps);
 assert.deepEqual(final.playback,playback);
 assert.deepEqual([final.frameCount,final.width,final.height,final.upscale.pixelCorrection?.downscale],qhd?[count,2560,1440,pixel?2:undefined]:[count,128,128,2]);
 assert.deepEqual(final.upscale.finalGeometry,qhd?{method:'uniform-resize-v1',width:2560,height:1440}:undefined);
 assert.equal(final.upscale.pixelCorrection?.upscaledFramesSha256,pixel?sha(canonical(upscale.map(sha))):undefined);
 assert.equal(chooseCinematicSequence(path),null);
 const {readdir}=await import('node:fs/promises');
 assert.deepEqual(await readdir(join(checkpointRoot,officialRequestId,variant)),[]);
});

test('upscale claim consumes all pinned frames once, never calls Wan, and does not write final state after handoff',async t=>{
 const f=fixture(t),seq='request.official.'+'d'.repeat(64),key='cinematic_sequence_upscale',type='cinematic.sequence.upscale';
 const schemaVersion='ngs.cinematic-sequence-upscale.v1',taskId='workflow.task.'+sha(canonical([officialRequestId,key]));
 const input={sequenceId:seq,sourceSha256:sha(source),playback,expectedRevision:1};
 const body=canonical({schemaVersion,projectId:'binari',...input});
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,schemaVersion,body,sha(body));
 f.db.prepare('UPDATE workflow_tasks SET task_id=?,task_key=?,task_type=?,task_input=?').run(taskId,key,type,canonical(input));
 assert.equal(chooseCinematicSequence(f.path),null);
 assert.deepEqual({...chooseCinematicSequence(f.path,{allowUpscale:true})},{taskId,officialRequestId});
 const original={schemaVersion:'ngs.cinematic-sequence-result.v1',title:'잎끝의 미풍',officialRequestId:seq,sourceSha256:input.sourceSha256,width:128,height:128,
  masterFps:24,frameCount:45,frames:raw.frames.map((b,index)=>({index,bytes:b.length,sha256:sha(b)}))};
 let resized=0,staged=0;
 const {state}=await executeCinematicSequence(f.db,{taskId,officialRequestId},new AbortController().signal,{
  makeDir:async()=>f.root,cleanup:async()=>{},
  runI2V:()=>assert.fail('never regenerate animation'),
  runUpscale:async job=>{resized++;assert.deepEqual(job.output,raw);return {...raw,width:256,height:256,frames:raw.frames.map((_,i)=>still(i,{w:256,h:256}))};},
  ports:{read:async()=>({input,original}),inputFrame:async(_claim,i)=>({...original.frames[i],base64:raw.frames[i].toString('base64')}),
   stage:async(_claim,f)=>{assert.equal(f.index,staged++);return {ok:true,index:f.index,sha256:f.sha256};},
   publish:async(_claim,m)=>{assert.equal(resized,1);assert.equal(staged,45);assert.equal(m.width,256);assert.deepEqual(m.playback,playback);
    assert.equal(m.upscale.sourceSequenceId,seq);assert.match(m.title,/^잎끝의 미풍 · 업스케일링 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} KST$/u);return {ok:true,resultRef};}}
 });
 assert.equal(state,'handed_off');
 // A mock positive ACK cannot create a success write by itself. Real PDS commits first.
 assert.equal(f.db.prepare('SELECT status FROM workflow_tasks').get().status,'running');
});

for(const native of [false,true])test('background derivative retains the '+(native?'17/16':'8/24')+' frame grid, exact 16:9, and pinned group linkage without calling Wan',async t=>{
 const count=native?17:8,fps=native?16:24;
 const f=fixture(t),sequenceId='request.official.'+'e'.repeat(64),key='background_animation_upscale',type='background.animation.upscale';
 const schemaVersion='ngs.background-animation-upscale.v1',taskId='workflow.task.'+sha(canonical([officialRequestId,key]));
 const playback={durationFrames:native?17:84,speedCurve:[{frame:0,rate:native?1:1/6}],cameraCurve:[{frame:0,zoom:1,x:.5,y:.5}]};
 const input={sequenceId,sourceSha256:sha(source),playback,expectedRevision:0};
 const body=canonical({schemaVersion,projectId:'binari',...input});
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,schemaVersion,body,sha(body));
 f.db.prepare('UPDATE workflow_tasks SET task_id=?,task_key=?,task_type=?,task_input=?').run(taskId,key,type,canonical(input));
 assert.equal(chooseCinematicSequence(f.path),null);
 assert.equal(chooseCinematicSequence(f.path,{allowUpscale:true}).taskId,taskId);
 const geometry={w:2560,h:1440},large={w:5120,h:2880};
 const inFrames=Array.from({length:count},(_,i)=>still(i,geometry)),outFrames=Array.from({length:count},(_,i)=>still(i,large));
 const group={requestId:'request.official.'+'8'.repeat(64),variant:'pixel',backgroundSha256:'a'.repeat(64)};
 const original={schemaVersion:'ngs.cinematic-sequence-result.v1',officialRequestId:sequenceId,sourceSha256:input.sourceSha256,
  width:geometry.w,height:geometry.h,masterFps:fps,frameCount:count,playback,group,frames:inFrames.map((b,index)=>({index,bytes:b.length,sha256:sha(b)}))};
 let staged=0;
 const {state}=await executeCinematicSequence(f.db,{taskId,officialRequestId},new AbortController().signal,{
  makeDir:async()=>f.root,cleanup:async()=>{},runI2V:()=>assert.fail('must not regenerate'),
  runUpscale:async job=>{assert.equal(job.backgroundDerivative,true);assert.deepEqual(job.output.frames,inFrames);
   return {width:large.w,height:large.h,fps,frames:outFrames};},
  ports:{read:async()=>({input,original}),inputFrame:async(_,i)=>({...original.frames[i],base64:inFrames[i].toString('base64')}),
   stage:async(_,p)=>{assert.equal(p.index,staged++);assert.deepEqual(Buffer.from(p.base64,'base64'),outFrames[p.index]);return {ok:true,index:p.index,sha256:p.sha256};},
   publish:async(_,m)=>{assert.equal(staged,count);assert.deepEqual([m.width,m.height,m.frameCount,m.masterFps],[5120,2880,count,fps]);assert.deepEqual(m.playback,playback);
    assert.deepEqual(m.group,{...group,requestId:officialRequestId});assert.equal(m.upscale.sourceSequenceId,sequenceId);return {ok:true,resultRef};}}
 });
 assert.equal(state,'handed_off');
 assert.equal(f.db.prepare('SELECT status FROM workflow_tasks').get().status,'running');
});
