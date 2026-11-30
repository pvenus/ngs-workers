import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,chmodSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {canonical,sha} from '../animation/vendor/planner-f24d23a/envelope.mjs';
import {animationForPreset,animationSourceSlot} from '../animation/vendor/npc-motion-selection-v1/npc-animation-regenerate-envelope.mjs';
import {motionSelectionSlot} from '../animation/vendor/npc-motion-selection-v1/envelope.mjs';
import {sequenceCheckpoints} from '../animation/sequence-checkpoint.mjs';
import {nextNpcStage,runNpcStage,handoffNpcRender} from '../animation/npc-staged-animation.mjs';
import {createNpcAnimationDownscaler} from '../postprocess/npc-animation-scale-render.mjs';
const python=process.env.NPC_SCALE_TEST_PYTHON;
const png=(w,h)=>execFileSync(python,['-c','from PIL import Image;import sys;im=Image.new("RGBA",tuple(map(int,sys.argv[1:])),(30,80,90,200));im.save(sys.stdout.buffer,format="PNG")',String(w),String(h)]);
for(const presentation of ['quarter','pixel'])test('three distinct claims and private files; upscale retry does not rerender: '+presentation,{skip:!python},async t=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'npc-staged-check-'));
 const dbPath=join(root,'worker.sqlite'),db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 const sql='CREATE TABLE workflow_runs (official_request_id,project_id,payload,payload_sha256,request_type,schema_version,registered_at,state,reason);'+
  'CREATE TABLE workflow_tasks (task_id,official_request_id,task_key,task_type,worker_type,task_input,depends_on_task_id,status,result_ref,updated_at,retry_count,save_started_at);';
 db.exec(sql);
 const officialRequestId='request.official.'+'4'.repeat(64),npcId='npc.fixture',motion='walk-flat',direction='e';
 const selection={presetId:motion,posePreset:'idle',assetSetSha256:'b'.repeat(64)};
 const payload={schemaVersion:'ngs.npc-animation.generate.v4',projectId:'binari',npcId,motionSelection:[selection],
  portrait:{sourceId:'named-idle-fixture',sourceSha256:'a'.repeat(64),officialRequestId:'request.official.'+'2'.repeat(64)},
  animationNames:[{presetId:motion,name:'걷기'}],presentations:[presentation]};
 const animation=animationForPreset(payload,motion,presentation),wire=canonical(payload),payloadSha256=sha(wire);
 db.prepare('INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,1,?,NULL)').run(officialRequestId,'binari',wire,payloadSha256,'npc.animation.generate-named',payload.schemaVersion,'planned');
 const stem='motion_'+motionSelectionSlot(animationSourceSlot(motion,presentation))+'_'+direction;
 const base={npcId,motion,direction,posePreset:'idle',assetSetSha256:selection.assetSetSha256,animation};
 const add=(p,op,lane,dep,extra,status)=>{
  const key=p+stem,id='workflow.task.'+sha(canonical([officialRequestId,key]));
  db.prepare('INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,?,?,NULL,10,0,NULL)').run(id,officialRequestId,key,op,lane,canonical({...base,...extra}),dep,status);return id;
 };
 const raw=add('animation_','npc.animation-native-png','animation',null,{output:'native-png'},'running');
 const up=add('npc_upscale_','npc.animation-render-upscale','postprocess',raw,{stage:'upscale'},'pending');
 const finish=add('npc_finish_','npc.animation-render-finish','postprocess',up,{stage:'finish'},'pending');
 const state=id=>db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=?').get(id);
 const source={generationId:'8'.repeat(48),portraitAssetId:'5'.repeat(64)+'.png',resultBasisSha256:'9'.repeat(64)};
 const signal=new AbortController().signal,dto={taskId:raw,officialRequestId,payloadSha256,npcId,claimStamp:10,projectId:'binari'};
 const store=sequenceCheckpoints(join(root,'checkpoints'),{npc:true});
 const original=png(768,432),upsampled=png(1536,864);
 assert.equal(nextNpcStage(dbPath,'upscale'),null);
 await handoffNpcRender({db,dto,stem,source,signal,store,output:{fps:24,frames:[original,original]}});
 assert.match(state(raw).result_ref,/^npc\.transient\./);
 assert.equal(nextNpcStage(dbPath,'upscale').taskId,up);
 assert.equal(nextNpcStage(dbPath,'finish'),null);
 const call=(stage,taskId,render,local)=>runNpcStage({db,job:{officialRequestId,taskId},stage,render,local,signal,store});
 assert.equal((await call('upscale',up,async()=>{throw Error('MODEL_ERROR');})).state,'failed');
 db.prepare('UPDATE workflow_tasks SET updated_at=10 WHERE task_id=?').run(up);
 const upResult=await call('upscale',up,async job=>{assert.deepEqual(job.frames,[original,original]);return [upsampled,upsampled];});
 assert.equal(upResult.state,'completed',JSON.stringify(upResult));
 assert.equal(nextNpcStage(dbPath,'finish').taskId,finish);
 const config=join(root,'render-config.json');writeFileSync(config,JSON.stringify({FRAME_ALPHA_PYTHON:python}));
 const down=await createNpcAnimationDownscaler(config);
 const result=await call('finish',finish,(job,kind,signal)=>{
  assert.equal(kind,presentation);return down({...job,outputWidth:384,outputHeight:216,pixelPostprocess:kind==='pixel',signal});
 },async(path,{body})=>{
  assert.match(path,/\/finish$/);assert.equal(body.claim.taskId,finish);
  assert.deepEqual([body.artifact.width,body.artifact.height,body.artifact.fps,body.artifact.frames.length],[384,216,24,2]);
  assert.deepEqual(body.artifact.source,source);
  assert.equal(state(finish).status,'running');
  db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(finish,finish);
  return {ok:true};
 });
 assert.equal(result.state,'handed_off',JSON.stringify(result));
 for(const stage of ['wan','upscale']){
  const stale=await store.read({requestId:officialRequestId,variant:stem,payloadSha256,stage,taskId:stage==='wan'?raw:up,optional:true});
  assert.equal(stale,null);
 }
});
