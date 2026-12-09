import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBackgroundPropAtlasRenderer,propAtlasShape} from './background-prop-atlas-render.mjs';
import {buildBackgroundSeedVR2Graph} from './seedvr2-upscale.mjs';

const exec=promisify(execFile),ffmpeg=process.env.FFMPEG??'/opt/homebrew/bin/ffmpeg';
test('dedicated model graph has one whole-atlas load and one 2x scale, no batching',()=>{
 const {prompt}=buildBackgroundSeedVR2Graph(1,{atlas:true});
 const nodes=Object.values(prompt);
 assert.equal(nodes.filter(n=>n.class_type==='LoadImage').length,1);
 assert.equal(nodes.filter(n=>n.class_type==='ImageBatch').length,0);
 assert.equal(nodes.find(n=>n.class_type==='ImageScaleBy').inputs.scale_by,2);
 assert.throws(()=>buildBackgroundSeedVR2Graph(2,{atlas:true}),/INPUT_SHAPE/);
});
test('whole QHD atlas uses AI once and output alpha uses exact doubled source geometry',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'prop-atlas-test-'));
 try{
  const input=join(dir,'in.png'),output=join(dir,'out.png'),restored=join(dir,'mock.png');
  const run=(args,options={})=>exec(ffmpeg,['-nostdin','-v','error','-filter_threads','1',...args],options);
  await run(['-f','lavfi','-i',"nullsrc=s=2560x1440,format=rgba,geq=r=255:g=180:b=10:a='if(between(X,10,20)*between(Y,12,22),255,0)'",'-frames:v','1','-threads','1',input]);
  await run(['-f','lavfi','-i','color=blue:s=5120x2880,format=rgb24','-frames:v','1','-threads','1',restored]);
  let n=0;
  const render=createBackgroundPropAtlasRenderer(async ({profile,output})=>{
   n++;
   assert.equal(profile,'background-prop-atlas');
   assert.equal(output.frames.length,1);
   assert.deepEqual(propAtlasShape(output.frames[0],2560,1440,{rgba:false}),{width:2560,height:1440});
   return {width:5120,height:2880,frames:[await readFile(restored)]};
  },{ffmpeg});
  const signal=new AbortController().signal;
  await writeFile(output,await render(await readFile(input),{signal}));
  assert.equal(n,1);
  const {stdout:alpha}=await run(['-i',output,'-vf','alphaextract','-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:16*1024*1024});
  assert.equal(alpha.length,5120*2880);
  assert.equal(alpha[24*5120+20],255);
  assert.equal(alpha[45*5120+41],255);
  assert.equal(alpha[23*5120+20],0);
  assert.equal(alpha[45*5120+42],0);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('production queue only consumes the completed staged atlas and publishes a single claim',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {realpath,chmod}=await import('node:fs/promises');
 const {canonical,sha}=await import('../image/vendor/planner-f24d23a/envelope.mjs');
 const {layerChildKey,layerCreateType,layerCreateSchema,layerImageSchema,layerMasterConceptId,layerSetId,layerManifest}=await import('../image/background-layer-envelope.mjs');
 const {nextBackgroundPropAtlas,runBackgroundPropAtlas}=await import('./background-prop-atlas-worker.mjs');
 const dir=await realpath(await mkdtemp(join(tmpdir(),'prop-atlas-task-test-')));
 const dbPath=join(dir,'tasks.sqlite'),db=new DatabaseSync(dbPath);
 try{
  await chmod(dbPath,0o600);
  db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
   request_type TEXT,project_id TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,reason TEXT);
   CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_key TEXT,task_type TEXT,worker_type TEXT,
   status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,result_ref TEXT,task_input TEXT,depends_on_task_id TEXT,retry_limit INTEGER DEFAULT 30);`);
  const officialRequestId='request.official.'+'a'.repeat(64),bundleId=layerSetId(officialRequestId);
  const direction='Keep composition and placement';
  const layers=[['sky','far'],['distant-scenery','middle'],['prop-sheet','near']].map(([id,role])=>({id,role,direction}));
  const originalSha256='b'.repeat(64),masterSha256='c'.repeat(64);
  const parent={schemaVersion:layerCreateSchema,projectId:'binari',title:'Fixture',scene:'Fixture',depthGroup:'detail-prop-sheet',
   reference:{bundleId:'background.layers.'+'d'.repeat(64),officialRequestId:'request.official.'+'e'.repeat(64),sha256:originalSha256},layers};
  const body=canonical(parent);
  db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,?,'binari',?,?,?,NULL)").run(officialRequestId,layerCreateType,layerCreateSchema,body,sha(body));
  const type='background.prop-sheet.upscale';
  const digest=type=>'workflow.task.'+sha(canonical([officialRequestId,type,3,'prop-sheet']));
  const taskId=digest(type),sourceId=digest('background.layer.render-image');
  const slot=canonical({index:3,id:'prop-sheet',role:'near'});
  const insert=db.prepare(`INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id)
   VALUES(?,?,?,?,?,'pending',?,?)`);
  insert.run(sourceId,officialRequestId,'background_layer_render_3','background.layer.image','image',slot,null);
  insert.run(taskId,officialRequestId,'background_prop_sheet_upscale',type,'upscale',slot,sourceId);
  assert.equal(nextBackgroundPropAtlas(dbPath),null);
  const sourceRef=layerManifest(bundleId,officialRequestId,3,'prop-sheet-rendered');
  db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(sourceRef,sourceId);
  assert.deepEqual({...nextBackgroundPropAtlas(dbPath)},{taskId,officialRequestId});
  const fixture=async (w,h)=>{
   const path=join(dir,`${w}.png`);
   await exec(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',`color=c=black@0.1:s=${w}x${h},format=rgba`,'-frames:v','1','-threads','1',path]);
   return readFile(path);
  };
  const raw=await fixture(2560,1440),scaled=await fixture(5120,2880);
  const input={schemaVersion:layerImageSchema,projectId:'binari',parentId:officialRequestId,bundleId,masterConceptId:layerMasterConceptId,masterSha256,
   index:3,id:'prop-sheet',role:'near',title:parent.title,direction,originalSha256,previousSha256:originalSha256};
  const resultRef=layerManifest(bundleId,officialRequestId,3,'prop-sheet');
  let renders=0,publications=0;
  const assertClaim=claim=>{
   assert.equal(claim.taskId,taskId);assert.equal(claim.payloadSha256,sha(body));
   assert.equal(db.prepare('SELECT updated_at FROM workflow_tasks WHERE task_id=?').get(taskId).updated_at,claim.claimStamp);
  };
  const signal=new AbortController().signal;
  const opts={dbPath,taskId,officialRequestId,signal,
   render:async bytes=>{renders++;assert.deepEqual(bytes,raw);return scaled;},
   ports:{
    read:async claim=>{assertClaim(claim);return {input,reference:{sha256:sha(raw),base64:raw.toString('base64')}};},
    publish:async (claim,artifact)=>{
     assertClaim(claim);publications++;assert.equal(artifact.sha256,sha(scaled));assert.deepEqual(Buffer.from(artifact.base64,'base64'),scaled);
     return {schemaVersion:'ngs.background-layer-published.v1',status:'published',childKey:layerChildKey(officialRequestId,3),
      path:resultRef,parentId:officialRequestId,bundleId,index:3,sha256:artifact.sha256,width:5120,height:2880,alpha:'transparency',originalSha256,masterSha256};
    },
    reconcile:async()=>{assert.fail('Verified publication should not reconcile');},
   }};
  assert.deepEqual(await runBackgroundPropAtlas(opts),{state:'completed',taskId,resultRef});
  assert.deepEqual(await runBackgroundPropAtlas(opts),{state:'stale',taskId});
  assert.equal(renders,1);assert.equal(publications,1);
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
