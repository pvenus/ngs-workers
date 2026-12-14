import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {crc32,deflateSync} from 'node:zlib';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {imageTick,parseImageArgs,selectImageTasks} from './image-runner.mjs';
import {sourceType,sourceSchema,sourceKey,cinematicDesignId,selectCinematicDesign,backgroundDesignId,validBackgroundRenderInput,validCinematicReferenceContext,validCinematicReferences,runUiAssetFromPath,runCinematicSourceFromPath} from './cinematic-source-worker.mjs';

const input={title:'빈 마루',prompt:'저녁의 마당, 바람에 흔들리는 한 점의 불빛.'};
const title='시네마틱 영상 디자인',markdown='# '+title+'\n\n## 먹선과 형태\n\n마른 붓의 굵은 먹선과 큰 여백.\n';
const design={categoryId:cinematicDesignId,markdown,sha256:sha(markdown)};
const concept=()=>({document:{projectId:'ProjectBS',hierarchy:{groups:[{id:'group.art-design',categoryIds:[cinematicDesignId,'other']}],
 archivedCategoryIds:[]},sections:[{id:cinematicDesignId,title,fields:[{id:'content',value:markdown}]},
  {id:'other',title:'다른 디자인',fields:[{id:'content',value:'exclude-this-other-section'}]}]}});
const officialRequestId='request.official.'+'5'.repeat(64);
const taskId='workflow.task.'+sha(canonical([officialRequestId,sourceKey]));
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
const chunk=(tag,raw)=>{
 const b=Buffer.concat([Buffer.from(tag),raw]);return Buffer.concat([u32(raw.length),b,u32(crc32(b))]);
};
const image=(h, rows=Buffer.alloc(h*(1536*3+1)),w=1536)=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
 chunk('IHDR',Buffer.concat([u32(w),u32(h),Buffer.from([8,2,0,0,0])])),
 chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
const png=image(768),backgroundPng=image(1024);
const resultRef='binari/cinematics/sources/'+sha(png)+'.json';
function fixture(t,request=input,background=false){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cinematic-source-stage-')));
 const dbPath=join(dir,'db.sqlite');writeFileSync(dbPath,'',{mode:0o600});
 const db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,updated_at,reason);
  CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count,portrait_read_owner_pid INTEGER,save_started_at INTEGER);`);
 const mode=typeof background==='string'?background:null;
 const type=mode?'ui.asset.'+mode:sourceType,
  schema=mode?'ngs.ui-asset-'+mode+'.v1':sourceSchema,
  key=mode?'ui_asset_'+mode:sourceKey;
 const id='workflow.task.'+sha(canonical([officialRequestId,key]));
 const payload=canonical({schemaVersion:schema,projectId:'binari',...request});
 db.prepare("INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,1,'planned',1,NULL)").run(officialRequestId,'binari',type,schema,payload,sha(payload));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,NULL,'pending',0,NULL,NULL)").run(id,officialRequestId,key,type,'image',canonical(request));
 const state=()=>db.prepare('SELECT status,result_ref,updated_at,retry_count,portrait_read_owner_pid FROM workflow_tasks').get();
 return {db,dbPath,state,payload};
}
const safeCheck=async()=>({ready:true});
test('resident claims an image-only job and retries exact PNG bytes only after lost ACK, then completes',async t=>{
 const f=fixture(t),order=[];
 const pds={capability:async(_signal,operation)=>{assert.equal(operation,sourceType);return true;},
 readCinematicSource:async claim=>{order.push('read');assert.deepEqual(claim,{officialRequestId,taskId,projectId:'binari',
  payloadSha256:sha(f.payload),claimStamp:f.state().updated_at});return input;},
 readCinematicConcept:async()=>{order.push('design');return concept();},
 publishCinematicSource:async(claim,artifact)=>{
  order.push('publish');assert.equal(f.state().portrait_read_owner_pid,null);assert.equal(claim.claimStamp,f.state().updated_at);
  assert.deepEqual(artifact,{sha256:sha(png),bytes:png.length,width:1536,height:768,base64:png.toString('base64')});
  if(order.length===4)throw Error('lost');return {ok:true,resultRef};
 }};
 const renderCinematicSource=async direction=>{order.push('render');assert.equal(f.state().portrait_read_owner_pid,process.pid);assert.deepEqual(direction,{...input,design});return png;};
 const result=await imageTick({...f,mode:'run',pds,renderCinematicSource},{check:safeCheck});
 assert.equal(result.state,'completed');assert.equal(result.designSha256,design.sha256);
 assert.deepEqual(order,['read','design','render','publish','publish']);
 assert.equal(f.state().result_ref,resultRef);
 assert.equal((await imageTick({...f,mode:'run',pds,renderCinematicSource},{check:safeCheck})).state,'idle');
});
test('local native or input failure records normal failure and does not immediately rerun',async t=>{
 for(const mismatched of [true,false]){
  const f=fixture(t);let gen=0;
  const pds={capability:async()=>true,readCinematicSource:async()=>mismatched?{...input,title:'다른 제목'}:input,
   readCinematicConcept:async()=>concept(),publishCinematicSource:async()=>assert.fail('must not publish')};
  const renderCinematicSource=async()=>{gen++;throw Error('unknown model outcome');};
  const options={...f,mode:'run',pds,renderCinematicSource};
  const r=await imageTick(options,{check:safeCheck});
  assert.equal(r.state,'failed');assert.equal(f.state().retry_count,0);assert.equal(f.state().portrait_read_owner_pid,null);
  assert.equal(r.diagnostic.stage,mismatched?'read-inputs':'render');
  if(!mismatched)assert.equal((await imageTick(options,{check:safeCheck})).state,'idle');
  assert.equal(gen,mismatched?0:1);
 }
});
test('selects the registered active design only and fails closed without worker fallback',async t=>{
 assert.deepEqual(selectCinematicDesign(concept()),design);
 const badCases=[
  doc=>{doc.projectId='other-project';},
  doc=>{doc.sections[0].id='some-other-style';},
  doc=>{doc.hierarchy.archivedCategoryIds.push(cinematicDesignId);},
  doc=>{doc.hierarchy.groups[0].categoryIds=[];},
  doc=>{doc.sections[0].fields[0].value='missing markdown title';},
 ];
 for(const mutate of badCases){
  const source=concept();mutate(source.document);const f=fixture(t);
  const pds={capability:async()=>true,readCinematicSource:async()=>input,readCinematicConcept:async()=>source,
   publishCinematicSource:async()=>assert.fail('must not publish')};
  const result=await imageTick({...f,mode:'run',pds,renderCinematicSource:()=>assert.fail('must not invoke model')},{check:safeCheck});
  assert.equal(result.state,'failed');assert.equal(result.code,'CINEMATIC_DESIGN_UNAVAILABLE');
 }
});

test('Python trusted bridge sends one opaque native descriptor and skips alpha validation',()=>{
 const helper=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const script=String.raw`
import runpy,sys,json,hashlib
run=runpy.run_path(sys.argv[1])["run"]
def digest(x): return hashlib.sha256(json.dumps(x,sort_keys=True).encode()).hexdigest()
class Runner:
 def generate(self,claim):
  d=claim["providerRequest"]; assert d["arguments"]["transparent_background"] is False
  prompt=d["arguments"]["prompt"]
  assert "2:1, 1536×768" in prompt and "directly on the 2:1 canvas" in prompt and "빈 마루" in prompt
  assert prompt.index("마른 붓의 굵은 먹선과 큰 여백") < prompt.index("[Exact shot request]")
  assert json.loads(prompt.split("[Exact shot request]\n",1)[1])["prompt"] == "저녁의 마당, 바람에 흔들리는 한 점의 불빛."
  assert "exclude-this-other-section" not in prompt
  assert "typography, or logos in ordinary scenes" in prompt
  assert "standalone logo card" in prompt and "only the supplied logo wording, exactly as written" in prompt
  assert "request title alone does not qualify" in prompt
  raw=bytes.fromhex(fixture)
  return raw,{**claim,"sha256":hashlib.sha256(raw).hexdigest(),"actualToolOutput":True}
 def execution_evidence(self): return {"outcome":"joined"}
def prohibited(*a): raise AssertionError("must not invoke portrait/alpha")
from types import SimpleNamespace
import base64
run.__globals__["bind"]=lambda *_:(prohibited,lambda *_:(Runner(),SimpleNamespace(settled=True)),prohibited,None,None,digest,prohibited)
data = json.load(sys.stdin)
fixture = data.pop("fixture")
result=run(SimpleNamespace(stopped=SimpleNamespace(is_set=lambda:False)),
           {"mode":"render-cinematic-source","data":data},"config","pin")
assert result["code"]==0
sys.stdout.buffer.write(base64.b64decode(result["base64"]))
`;
 const p=spawnSync('/usr/bin/python3',['-B','-c',script,helper],{input:JSON.stringify({...input,design,fixture:png.toString('hex')})});
 assert.equal(p.status,0,p.stderr.toString());
 assert.deepEqual(p.stdout,png);
});

test('3:2 ImageGen result is retained byte for byte as a cinematic source',async t=>{
 const f=fixture(t),ref='binari/cinematics/sources/'+sha(backgroundPng)+'.json';
 const pds={capability:async()=>true,readCinematicSource:async()=>input,readCinematicConcept:async()=>concept(),
  publishCinematicSource:async(_,artifact)=>{
   assert.equal(artifact.height,1024);assert.deepEqual(Buffer.from(artifact.base64,'base64'),backgroundPng);
   return {ok:true,resultRef:ref};
  }};
 const result=await imageTick({...f,mode:'run',pds,renderCinematicSource:async()=>backgroundPng},{check:safeCheck});
 assert.equal(result.state,'completed');assert.equal(f.state().result_ref,ref);
});

test('bad original geometry records exact dimensions without publishing; lost publish ACK stays unresolved',async t=>{
 for(const bad of [true,false]){
  const f=fixture(t),raw=Buffer.from(png);
  if(bad)raw.writeUInt32BE(4192,16);
  let sends=0;
  const pds={capability:async()=>true,readCinematicSource:async()=>input,readCinematicConcept:async()=>concept(),
   publishCinematicSource:async()=>{sends++;throw Error('unconfirmed');}};
  const r=await imageTick({...f,mode:'run',pds,renderCinematicSource:async()=>raw},{check:safeCheck});
  assert.equal(f.state().portrait_read_owner_pid,null);
  assert.equal(sends,bad?0:2);
  assert.equal(r.state,bad?'failed':'requires_reconciliation');
  assert.equal(f.state().status,bad?'failed':'running');
  if(bad)assert.deepEqual(r.diagnostic,{stage:'validate-png',reason:'CINEMATIC_SOURCE_PNG_GEOMETRY_INVALID',width:4192,height:768});
  else assert.equal(r.diagnostic.stage,'publish');
 }
});

test('after publish transport loss, use fenced absence or an exact persisted result, never guess',async t=>{
 for(const scenario of ['absent','published','unexpected','unavailable']){
  await t.test(scenario,async t=>{
   const f=fixture(t);let rendered=0,sent=0,reads=0,canonicalArtifact;
   const pds={capability:async()=>true,readCinematicSource:async()=>input,
    readCinematicConcept:async()=>concept(),publishCinematicSource:async(_claim,artifact)=>{
     sent++;
     if(canonicalArtifact)assert.deepEqual(artifact,canonicalArtifact);
     canonicalArtifact=artifact;throw Error('DOCUMENT_WORKER_LOCAL_TRANSPORT');
    },
    reconcileCinematicSource:async claim=>{
     assert.equal(claim.claimStamp,f.state().updated_at);reads++;
     if(scenario==='absent')return {state:'absent_fenced'};
     if(scenario==='published'){
      if(reads===1)throw Error('PDS restarting');
      return {state:'published',resultRef};
     }
     if(scenario==='unexpected')return {state:'published',resultRef:'binari/cinematics/sources/changed.json'};
     return {};
    }};
   const opts={...f,officialRequestId,taskId,pds,renderCinematicSource:async()=>{rendered++;return png;},reconcileDelays:[0,0]};
   const {runCinematicSourceFromPath}=await import('./cinematic-source-worker.mjs');
   const result=await runCinematicSourceFromPath(opts);
   assert.equal(sent,2);assert.equal(rendered,1);
   if(scenario==='absent'){
    assert.equal(result.state,'failed');assert.equal(result.code,'CINEMATIC_SOURCE_PUBLICATION_ABSENT_FENCED');
    assert.equal(f.state().status,'failed');assert.equal(f.state().retry_count,0);assert.equal(f.state().result_ref,null);
    assert.equal((await runCinematicSourceFromPath(opts)).state,'not_claimable');
   }else if(scenario==='published'){
    assert.equal(reads,2);assert.equal(result.state,'completed');assert.equal(f.state().result_ref,resultRef);
   }else{
    assert.equal(result.state,'requires_reconciliation');assert.equal(f.state().status,'running');
   }
  });
 }
});


const uiPngFixture=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
 chunk('IHDR',Buffer.concat([u32(8),u32(3),Buffer.from([8,6,0,0,0])])),
 chunk('IDAT',deflateSync(Buffer.alloc(3*(8*4+1)))),chunk('IEND',Buffer.alloc(0))]);
const uiDesignMarkdown='# UI 디자인\n\n한지와 먹글씨';
const uiDesign={categoryId:'category.add.4573d0a2e2c659fc0bba561ba5774ac8',markdown:uiDesignMarkdown,sha256:sha(uiDesignMarkdown)};
test('UI generation uses only bound design and PDS alone completes',async t=>{
 const input={kind:'button',title:'들어가기',prompt:'wide 3:1'};
 const f=fixture(t,input,'generate'),events=[];
 const ref='binari/ui-assets/'+officialRequestId+'/manifest.json';
 const pds={
  capability:async(_signal,type)=>{assert.equal(type,'ui.asset.generate');return true;},
  readUiAsset:async(op,claim)=>{events.push('read');assert.equal(claim.claimStamp,f.state().updated_at);assert.equal(op,'ui.asset.generate');return {...input,design:uiDesign};},
  publishUiAsset:async(_op,claim,artifact)=>{
   events.push('publish');
   assert.equal(f.state().status,'running');
   assert.deepEqual(artifact,{sha256:sha(uiPngFixture),base64:uiPngFixture.toString('base64'),designSha256:uiDesign.sha256});
   f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?").run(ref,claim.claimStamp+1);
   return {ok:true,resultRef:ref};
  }};
 const result=await imageTick({...f,mode:'run',pds,renderUiAsset:async args=>{
  events.push('render');assert.deepEqual(args,{...input,design:uiDesign});return uiPngFixture;
 }},{check:safeCheck});
 assert.equal(result.state,'completed');assert.equal(f.state().result_ref,ref);
 assert.deepEqual(events,['read','render','publish']);
});
test('retired UI import rows are never dispatched and remain unmodified',async t=>{
 const f=fixture(t,{kind:'logo',title:'비나리',sha256:sha(uiPngFixture)},'import');
 const operation='ui.asset.import',before=f.state(),never=()=>assert.fail('retired import must not dispatch');
 const pds={capability:never,readUiAsset:never,publishUiAsset:never};
 assert.deepEqual(await imageTick({...f,mode:'run',pds,renderUiAsset:never},{check:safeCheck}),{state:'idle'});
 assert.throws(()=>parseImageArgs(['--execute','--db',f.dbPath,'--official-request-id',officialRequestId,
  '--task-id',f.taskId,'--operation',operation]),/IMAGE_WORKER_EXPLICIT_MODE_REQUIRED/);
 await assert.rejects(runUiAssetFromPath({...f,operation,pds,renderUiAsset:never}),/UI_ASSET_PORT_REQUIRED/);
 assert.deepEqual(f.state(),before);
});
test('UI ambiguous handoff never lets the image worker own a reserved save',async t=>{
 const input={kind:'logo',title:'비나리',prompt:'한지와 먹글씨'};
 const f=fixture(t,input,'generate');
 const pds={capability:async()=>true,readUiAsset:async()=>({...input,design:uiDesign}),publishUiAsset:async()=>{
  f.db.exec("UPDATE workflow_tasks SET save_started_at=updated_at");
  throw Error('connection lost');
 }};
 const result=await imageTick({...f,mode:'run',pds,renderUiAsset:async()=>uiPngFixture},{check:safeCheck});
 assert.equal(result.state,'requires_reconciliation');
 assert.equal(f.state().status,'running');
});
test('UI native transparent descriptor uses dedicated artwork proportions without slice/stretch',()=>{
 const helper=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const script=String.raw`
import runpy,sys,json,hashlib
from types import SimpleNamespace
run=runpy.run_path(sys.argv[1])["run"]
def digest(x): return hashlib.sha256(json.dumps(x,sort_keys=True).encode()).hexdigest()
class Runner:
 def generate(self,claim):
  args=claim["providerRequest"]["arguments"]
  assert args["transparent_background"] is True and "wide 3:1" in args["prompt"]
  assert "Do not stretch" in args["prompt"] and "nine-slice" in args["prompt"]
  assert "한지와 먹글씨" in args["prompt"] and "들어가기" in args["prompt"]
  raw=b'bridge-test-PNG-placeholder'
  return raw,{**claim,"sha256":hashlib.sha256(raw).hexdigest(),"actualToolOutput":True}
 def execution_evidence(self): return {"outcome":"joined"}
def prohibited(*a): raise AssertionError("UI must not invoke a scene, a reference, or portrait silhouette validation")
pairs=SimpleNamespace(descriptor=prohibited)
def factory(*a): raise AssertionError("wording must not use NPC portrait factory")
factory.ui_asset=lambda *_:(Runner(),SimpleNamespace(settled=True))
run.__globals__["bind"]=lambda *_:(factory,prohibited,prohibited,pairs,None,digest,prohibited)
r=run(SimpleNamespace(stopped=SimpleNamespace(is_set=lambda:False)),{"mode":"render-ui-asset","data":json.load(sys.stdin)},"config","pin")
assert r["code"]==0
`;
 const r=spawnSync('python3',['-c',script,helper],{input:JSON.stringify({kind:'button',title:'들어가기',prompt:'wide 3:1',design:uiDesign}),encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});

test('retired named portrait versions never reach PDS or image generation',async t=>{
 for(let v=1;v<=4;v++){
  const f=fixture(t),operation='npc.portrait.add',key='npc_portrait_add',schema='ngs.npc-portrait-add.v'+v;
  const input={npcId:'npc.fixture',...(v===4?{}:{key:'quiet'}),name:'차분',requirements:'같은 요청'};
  const id='workflow.task.'+sha(canonical([officialRequestId,key])),payload=canonical({schemaVersion:schema,projectId:'binari',...input});
  f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(operation,schema,payload,sha(payload));
  f.db.prepare('UPDATE workflow_tasks SET task_id=?,task_key=?,task_type=?,task_input=?').run(id,key,operation,canonical(input));
  const fail=async()=>{assert.fail('retired worker made a live call');};
  await imageTick({...f,mode:'run',pds:{capability:async()=>true,readUiAsset:fail,publishUiAsset:fail},render:fail},{check:safeCheck});
  assert.equal(f.state().status,'pending');
 }
});

test('historical eight-way worker request is not claimed by the current resident',async t=>{
 const {eightType,eightSchema,eightKey,eightRef}=await import('./portrait-eight-contract.mjs');
 const f=fixture(t),reference={assetId:sha(png)+'.png',sha256:sha(png),base64:png.toString('base64')};
 const input={npcId:'npc.fixture',source:{id:'named-combat',sha256:reference.sha256},direction:'n'},key=eightKey(0,'n');
 const payload=canonical({schemaVersion:eightSchema,projectId:'binari',npcId:input.npcId,portraits:[input.source]});
 const id='workflow.task.'+sha(canonical([officialRequestId,key])), resultRef=eightRef(input),basis='d'.repeat(64);
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(eightType,eightSchema,payload,sha(payload));
 f.db.prepare('UPDATE workflow_tasks SET task_id=?,task_key=?,task_type=?,task_input=?').run(id,key,eightType,canonical(input));
 let calls=0;
 const pds={capability:async()=>assert.fail('historical eight-way must not access PDS')};
 const result=await imageTick({...f,mode:'run',pds,render:async()=>assert.fail('historical eight-way must not render')},{check:safeCheck});
 assert.equal(result.state,'idle');
});

test('v2 pins the selected scene and gives spiritual and pixel independent copies of the original',async t=>{
 const {runBackgroundPixel}=await import('../postprocess/background-pixel-worker.mjs');
 const opts={title:'빈 마루',timeOfDay:'저녁',season:'가을',mood:'적막',color:'먹색',location:'한옥',requirements:'기둥 유지, 물웅덩이',additionalNotes:'',spiritualRequirements:'붉은 안개'};
 const f=fixture(t,opts,true);
 const sourceSceneSha256=sha(backgroundPng),taskInput={...opts,sourceSceneSha256};
 const payload=canonical({schemaVersion:'ngs.background-pixel-workflow.v2',projectId:'binari',...taskInput});
 const taskFor=key=>'workflow.task.'+sha(canonical([officialRequestId,key]));
 const type='background.pixel.workflow',resultRef=bytes=>'binari/cinematics/backgrounds/'+sha(bytes)+'.json';
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,'ngs.background-pixel-workflow.v2',payload,sha(payload));
 f.db.prepare('DELETE FROM workflow_tasks').run();
 const keys=['background_original','background_spiritual','background_pixel_generate','background_pixel_postprocess'];
 for(const [idx,key] of keys.entries()){
  const parent=idx===3?keys[2]:idx?keys[0]:null;
  f.db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,?,'pending',0,NULL,NULL)").run(taskFor(key),officialRequestId,key,type,
   idx===3?'postprocess':'image',canonical(taskInput),parent?taskFor(parent):null);
 }
 const snapshot=concept(),spiritMarkdown='# 영적 시야 배경 디자인\n\n흑청색 안개로 대기를 변화시킨다.';
 snapshot.document.hierarchy.groups[0].categoryIds.push(backgroundDesignId,'category.add.a0e8220bcf67b2be3252ecd122ec299b');
 snapshot.document.sections.push({id:backgroundDesignId,title:'배경 디자인 설계',fields:[{id:'content',value:'# 배경 디자인 설계\n\n동선 유지'}]},
  {id:'category.add.a0e8220bcf67b2be3252ecd122ec299b',title:'영적 시야 배경 디자인',fields:[{id:'content',value:spiritMarkdown}]},
  {id:'expression',fields:[{id:'visualStyle',value:{schemaVersion:'ngs.character-style-contract.v1'}},
    {id:'visualProhibitions',value:{schemaVersion:'ngs.character-style-constraints.v1'}}]});
 const [original,spiritual,draft,final]=[1,2,3,4].map(n=>{
  const [w,h]=n===3?[512,288]:n===4?[2560,1440]:[1536,1024];
  const rows=Buffer.alloc(h*(w*3+1));rows[1]=n;return image(h,rows,w);
 });
 const operations=['original','spiritual','draft'],assets=[original,spiritual,draft];
 const rendered=[];
 assert.deepEqual(selectImageTasks(f.dbPath),[],'retired pixel workflow is not dispatched');
 const pds={readCinematicConcept:async()=>snapshot,
  readBackgroundChain:async operation=>{
   if(operation.endsWith('.original'))return {...taskInput,sceneReference:{sha256:sourceSceneSha256,base64:backgroundPng.toString('base64')}};
   return {...taskInput,sourceSha256:sha(original),base64:original.toString('base64')};
  },
  publishBackgroundChain:async(operation,_,artifact)=>({ok:true,resultRef:resultRef(assets[operations.indexOf(operation.split('.').at(-1))])}),
 };
 const renderCinematicSource=async data=>{
  rendered.push(data);return assets[['original','spiritual','pixel'].indexOf(data.backgroundStage)];
 };
 // Verify pixel + polish don't wait for the other rendering branch.
 for(const idx of [0,2]){
  const result=await runCinematicSourceFromPath({...f,operation:type+'.'+operations[idx],officialRequestId,taskId:taskFor(keys[idx]),
   pds,renderCinematicSource});
  assert.equal(result.state,'completed',JSON.stringify(result));assert.equal(result.resultRef,resultRef(assets[idx]));
 }
 const failed=await runBackgroundPixel({...f,officialRequestId,taskId:taskFor(keys[3]),pds:{
  read:async()=>({...taskInput,sourceSha256:sha(draft)}),asset:async()=>draft,
  publish:async()=>{assert.fail('no publication on processing failure');}},render:async()=>{throw Error('fixture');}});
 assert.equal(failed.state,'failed');
 const parked=f.db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=?');
 assert.equal(parked.get(taskFor(keys[2])).status,'completed');
 assert.equal(parked.get(taskFor(keys[2])).result_ref,resultRef(draft));
 f.db.prepare('UPDATE workflow_tasks SET updated_at=1 WHERE task_id=?').run(taskFor(keys[3]));
 const polished=await runBackgroundPixel({...f,officialRequestId,taskId:taskFor(keys[3]),pds:{
  read:async()=>({...taskInput,sourceSha256:sha(draft)}),asset:async()=>draft,
  publish:async()=>({ok:true,resultRef:resultRef(final)})},render:async (bytes,_sha,_signal,options)=>{assert.deepEqual(bytes,draft);assert.equal(options.normalize,true);return final;}});
 assert.equal(polished.state,'completed',JSON.stringify(polished));
 const spirit=await runCinematicSourceFromPath({...f,operation:type+'.spiritual',officialRequestId,taskId:taskFor(keys[1]),pds,renderCinematicSource});
 assert.equal(spirit.state,'completed',JSON.stringify(spirit));
 assert.deepEqual(rendered.map(c=>[c.backgroundStage,c.reference.sha256]),[['original',sourceSceneSha256],['pixel',sha(original)],['spiritual',sha(original)]]);
 assert.match(rendered[0].prompt,/물웅덩이/);assert.doesNotMatch(rendered[0].prompt,/붉은 안개/);
 assert.doesNotMatch(rendered[1].prompt,/물웅덩이|붉은 안개/);
 assert.match(rendered[2].prompt,/붉은 안개/);assert.doesNotMatch(rendered[2].prompt,/물웅덩이/);
 assert.equal(rendered[1].spiritual,undefined);
 assert.equal(rendered[2].spiritual.sha256,sha(spiritMarkdown));
 const helper=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const script=`
import importlib.util,json,sys
m=importlib.util.spec_from_file_location("native",sys.argv[1])
p=importlib.util.module_from_spec(m);m.loader.exec_module(p)
print(json.dumps([p.background_source_prompt(x) for x in json.load(sys.stdin)],ensure_ascii=False))
`;
 const native=spawnSync('/usr/bin/python3',['-B','-c',script,helper],{input:JSON.stringify(rendered),encoding:'utf8',maxBuffer:3*1024*1024});
 assert.equal(native.status,0,native.stderr);
 const [originPrompt,pixelPrompt,spiritPrompt]=JSON.parse(native.stdout);
 assert.match(originPrompt,/strong same-place reference, not as a render-style reference/);
 assert.match(originPrompt,/preserve its geometry, camera perspective, relative depths, layout/);
 assert.match(originPrompt,/Change only the requested environmental conditions/);
 assert.match(pixelPrompt,/640×360 logical grid/);
 assert.match(spiritPrompt,/Change the palette, lighting and atmosphere/);
 assert.ok(spiritPrompt.includes(spiritMarkdown));
});

function visionFixture(t,{extra=false,omitSpiritual=false,sourceSceneSha256=null}={}){
 const type='background.vision.workflow',schema='ngs.background-vision-workflow.v1';
 const opts={title:'폐가 V1',timeOfDay:'저녁',season:'가을',mood:'적막',color:'흑청색',location:'한옥',
  requirements:'비워 둔 낮은 동선',additionalNotes:'',...(omitSpiritual?{}:{spiritualRequirements:'마른 먹의 기척'})};
 const f=fixture(t,opts,true);
 const taskInput={...opts,sourceSceneSha256};
 const payload=canonical({schemaVersion:schema,projectId:'binari',...opts,...(sourceSceneSha256?{sourceSceneSha256}:{})});
 const taskFor=key=>'workflow.task.'+sha(canonical([officialRequestId,key]));
 const resultRef=bytes=>'binari/cinematics/backgrounds/'+sha(bytes)+'.json';
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(type,schema,payload,sha(payload));
 f.db.prepare('DELETE FROM workflow_tasks').run();
 const operation=variant=>type+'.'+variant;
 const keys=['background_original','background_spiritual',...(extra?['background_pixel_generate']:[])];
 for(const [i,key] of keys.entries())f.db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,?,'pending',0,NULL,NULL)")
  .run(taskFor(key),officialRequestId,key,type,'image',canonical(taskInput),i?taskFor(keys[0]):null);
 const snapshot=concept(),spiritMarkdown='# 영적 시야 배경 디자인\n\n검은 건필 먹선';
 snapshot.document.hierarchy.groups[0].categoryIds.push(backgroundDesignId,'category.add.a0e8220bcf67b2be3252ecd122ec299b');
 snapshot.document.sections.push({id:backgroundDesignId,title:'배경 디자인 설계',fields:[{id:'content',value:'# 배경 디자인 설계\n\n흑연과 푸른 파스텔'}]},
  {id:'category.add.a0e8220bcf67b2be3252ecd122ec299b',title:'영적 시야 배경 디자인',fields:[{id:'content',value:spiritMarkdown}]},
  {id:'expression',fields:[{id:'visualStyle',value:{schemaVersion:'ngs.character-style-contract.v1',style:'unwanted generic pixel style'}},
    {id:'visualProhibitions',value:{schemaVersion:'ngs.character-style-constraints.v1'}}]});
 const original=backgroundPng,rows=Buffer.alloc(1024*(1536*3+1));rows[1]=43;
 const spiritual=image(1024,rows);
 const pds={capability:async()=>true,readCinematicConcept:async()=>snapshot,
  readBackgroundChain:async op=>op.endsWith('.original')?taskInput:{...taskInput,sourceSha256:sha(original),base64:original.toString('base64')},
  publishBackgroundChain:async(_,__,artifact)=>({ok:true,resultRef:'binari/cinematics/backgrounds/'+artifact.sha256+'.json'})};
 const run=(variant,renderCinematicSource)=>imageTick({...f,mode:'execute',operation:operation(variant),officialRequestId,
  taskId:taskFor('background_'+variant),pds,renderCinematicSource},{check:safeCheck});
 return {...f,keys,pds,run,taskFor,resultRef,operation,original,spiritual};
}

test('vision workflow accepts exactly two image stages, then renders from the exact completed nonvision result',async t=>{
 const f=visionFixture(t), rendered=[];
 const render=async data=>{rendered.push(data);return data.backgroundStage==='original'?f.original:f.spiritual;};
 assert.deepEqual(selectImageTasks(f.dbPath).map(x=>x.operation),[f.operation('original')]);
 assert.equal((await f.run('spiritual',render)).state,'not_claimable');
 assert.equal((await f.run('original',render)).resultRef,f.resultRef(f.original));
 assert.deepEqual(selectImageTasks(f.dbPath).map(x=>x.operation),[f.operation('spiritual')]);
 assert.equal((await f.run('spiritual',render)).resultRef,f.resultRef(f.spiritual));
 assert.deepEqual(selectImageTasks(f.dbPath),[]);
 assert.deepEqual(rendered.map(x=>[x.backgroundStage,x.backgroundWorkflow,x.reference?.sha256]),
  [['original','vision',undefined],['spiritual','vision',sha(f.original)]]);
 assert.match(rendered[0].prompt,/비워 둔 낮은 동선/);
 assert.doesNotMatch(rendered[0].prompt,/마른 먹의 기척/);
 assert.match(rendered[1].prompt,/마른 먹의 기척/);
 const helper=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const script=`
import importlib.util,json,sys
m=importlib.util.spec_from_file_location("native",sys.argv[1])
p=importlib.util.module_from_spec(m);m.loader.exec_module(p)
print(json.dumps([p.background_source_prompt(x) for x in json.load(sys.stdin)],ensure_ascii=False))
`;
 const native=spawnSync('/usr/bin/python3',['-B','-c',script,helper],{input:JSON.stringify(rendered),encoding:'utf8'});
 assert.equal(native.status,0,native.stderr);
 const [originalPrompt,spiritualPrompt]=JSON.parse(native.stdout);
 assert.match(originalPrompt,/graphite contours.*cool-blue pastel/);
 assert.match(spiritualPrompt,/charcoal-black.*dry-brush ink/);
 assert.match(spiritualPrompt,/검은 건필 먹선/);
 assert.doesNotMatch(spiritualPrompt,/푸른 파스텔/);
 for (const p of [originalPrompt,spiritualPrompt])assert.doesNotMatch(p,/unwanted generic pixel style|640×360/);
});

test('vision workflow does not fall back to pixel or infer an alternate spiritual reference',async t=>{
 for(const options of [{extra:true},{omitSpiritual:true}]){
  const f=visionFixture(t,options);
  await assert.rejects(f.run('original',()=>assert.fail('invalid graph rendered')),/CINEMATIC_SOURCE_CLAIM_BINDING/);
 }
 const f=visionFixture(t);
 const other={sourceSha256:sha(f.spiritual),base64:f.spiritual.toString('base64')};
 assert.equal((await f.run('original',async()=>f.original)).state,'completed');
 const read=f.pds.readBackgroundChain;
 f.pds.readBackgroundChain=async op=>({...await read(op),...other});
 const result=await f.run('spiritual',()=>assert.fail('alternate reference rendered'));
 assert.equal(result.state,'failed');
 assert.equal(result.diagnostic.reason,'BACKGROUND_SOURCE_PIN_MISMATCH');
});

test('vision edit never publishes if the completed original reference changes during rendering',async t=>{
 const f=visionFixture(t);
 assert.equal((await f.run('original',async()=>f.original)).state,'completed');
 f.pds.publishBackgroundChain=async()=>assert.fail('publication attempted after reference changed');
 const result=await f.run('spiritual',async()=>{
  f.db.prepare('UPDATE workflow_tasks SET result_ref=? WHERE task_id=?')
   .run(f.resultRef(f.spiritual),f.taskFor('background_original'));
  return f.spiritual;
 });
 assert.equal(result.state,'failed');
 assert.equal(result.diagnostic.reason,'CINEMATIC_SOURCE_CLAIM_CHANGED');
});

const cinematicRefFixture=()=>{
 const characters=[{npcId:'npc.gyeol-r2-human',portraitSha256:sha(png)},
   {npcId:'npc.gyeol-r2-weasel',portraitSha256:sha(image(760))}];
 const story={storyId:'request.official.'+'2'.repeat(64),revision:4,beatIds:['hold','hush']};
 const references={backgroundSha256:sha(backgroundPng),characters,story};
 const referenceContext={
  images:[
   {kind:'background',sha256:references.backgroundSha256,label:'달빛굿 우물',base64:backgroundPng.toString('base64')},
   {kind:'character',sha256:characters[0].portraitSha256,label:'결 영안 인간형',base64:png.toString('base64')},
   {kind:'character',sha256:characters[1].portraitSha256,label:'결 비영안 족제비',base64:image(760).toString('base64')},
  ],
  story:{title:'젖지 않은 발자국',beats:[
   {id:'hold',kind:'direction',roleId:null,text:'',direction:'서진이 물길을 바라본다.'},
   {id:'hush',kind:'dialogue',roleId:'gyeol',text:'아저씨.',direction:'결이 숨을 낮춘다.'},
  ]},
  characters:[
   {npcId:characters[0].npcId,name:'결 영안 인간형',planning:'수호령은 그림자를 지킨다.'},
   {npcId:characters[1].npcId,name:'결 비영안 족제비',planning:''},
  ],
 };
 return {request:{...input,references},referenceContext};
};

test('claim verifies the ordered pinned source images and selected Story beats before exactly one model render',async t=>{
 const {request,referenceContext}=cinematicRefFixture();
 const f=fixture(t,request),out=image(769),order=[];
 const pds={
  capability:async()=>true,
  readCinematicSource:async claim=>{order.push('read');assert.equal(claim.payloadSha256,sha(f.payload));
   return {...request,referenceContext};},
  readCinematicConcept:async()=>{order.push('design');return concept();},
  publishCinematicSource:async(_,artifact)=>{order.push('publish');assert.equal(artifact.sha256,sha(out));
   return {ok:true,resultRef:'binari/cinematics/sources/'+sha(out)+'.json'};}
 };
 const renderCinematicSource=async value=>{
  order.push('render');assert.deepEqual(value,{...request,design,referenceContext});return out;
 };
 assert.equal((await imageTick({...f,mode:'run',pds,renderCinematicSource},{check:safeCheck})).state,'completed');
 assert.deepEqual(order,['read','design','render','publish']);
});

test('pin mismatches and an unchanged rendered reference never publish',async t=>{
 for(const type of ['swapped roles','spoofed bytes','different beat','unchanged output'])
 await t.test(type,async t=>{
  const {request,referenceContext}=cinematicRefFixture();
  if(type==='swapped roles')[referenceContext.images[0],referenceContext.images[1]]=[referenceContext.images[1],referenceContext.images[0]];
  if(type==='spoofed bytes')referenceContext.images[0].base64=png.toString('base64');
  if(type==='different beat')referenceContext.story.beats[0].id='unapproved';
  const f=fixture(t,request);
  const pds={capability:async()=>true,readCinematicSource:async()=>({...request,referenceContext}),
   readCinematicConcept:async()=>{assert.equal(type,'unchanged output');return concept();},
   publishCinematicSource:async()=>assert.fail('must not publish')};
  const r=await imageTick({...f,mode:'run',pds,renderCinematicSource:async()=>{
   assert.equal(type,'unchanged output');return png;
  }},{check:safeCheck});
  assert.equal(r.state,'failed');
  assert.equal(r.diagnostic.reason,type==='unchanged output'?'CINEMATIC_SOURCE_RENDER_UNCHANGED':'CINEMATIC_SOURCE_REFERENCE_READ_MISMATCH');
 });
});

const cinematicMultiFixture=(count=12)=>{
 const storyId='request.official.'+'2'.repeat(64),parentStoryId='request.official.'+'3'.repeat(64);
 const story={storyId,revision:4,beatIds:['chapter-source']};
 const role=['prop','character','background','background','prop','character'];
 const attached=Array.from({length:count},(_,i)=>({kind:role[i%role.length],raw:image(32+i),label:'선택 이미지 '+(i+1)}));
 const images=attached.map(({kind,raw},i)=>{
  if(kind==='background')return {kind:'background-composite',bundleId:'background.layers.'+'a'.repeat(64),
   revision:3,officialRequestId:'request.official.'+(i+10).toString(16).padStart(64,'0'),sha256:sha('plane-set:'+i)};
  if(kind==='prop')return {kind,propId:'myeongseon-jar',revision:3,sha256:'c'.repeat(64),assetSha256:sha(image(62+i))};
  return {kind:'portrait',npcId:'npc.gyeol-r2-human',posePreset:'named-portrait-'+i,sha256:sha(raw)};
 });
 // The prop manifest pin and image asset pin are different.
 const referenceContext={characters:[],images:attached.map(({kind,raw,label},i)=>{
  if(kind==='prop')raw=image(62+i);
  return {kind,sha256:sha(raw),base64:raw.toString('base64'),label,...(kind==='background'?{sourceSha256:images[i].sha256}:{})};
 }),story:{title:'첫 장',parentStoryId,casting:count?'referenced':'uncast',beats:[
  {id:'chapter-source',kind:'direction',roleId:null,text:'',direction:'문턱을 길게 보여준다. '.repeat(450)}
 ]}};
 const references={backgroundSha256:null,characters:[],story,...(count?{images}:{})};
 return {request:{...input,prompt:count?'[이미지 1]을 왼쪽에, [이미지 4]를 오른쪽에 배치.':input.prompt,references},referenceContext};
};

test('ordered chapter refs validate asset hashes, same-role order, casting, distinct pins and count',()=>{
 const {request,referenceContext}=cinematicMultiFixture();
 const refs=request.references;
 assert.equal(validCinematicReferences(refs),true);
 assert.equal(validCinematicReferenceContext(refs,referenceContext),true);
 assert.equal(validCinematicReferences({...refs,images:[...refs.images,refs.images[0]]}),false);
 assert.equal(validCinematicReferences({...refs,images:[...refs.images.slice(1),refs.images[1]]}),false);
 assert.equal(validCinematicReferences({...refs,images:[
  refs.images[0],{...refs.images[1],sha256:refs.images[0].assetSha256},
 ]}),false);
 assert.equal(validCinematicReferences({...refs,story:null}),false);
 assert.equal(validCinematicReferences({...refs,backgroundSha256:sha(png)}),false);
 const images=[...referenceContext.images];
 [images[2],images[3]]=[images[3],images[2]];
 assert.equal(validCinematicReferenceContext(refs,{...referenceContext,images}),false);
 assert.equal(validCinematicReferenceContext(refs,{...referenceContext,story:{...referenceContext.story,casting:'uncast'}}),false);
 assert.equal(validCinematicReferenceContext(refs,{...referenceContext,story:{...referenceContext.story,parentStoryId:refs.story.storyId}}),false);
});

for(const [type,make] of [['legacy',cinematicRefFixture],['mixed 12-slot chapter',cinematicMultiFixture]])
test('trusted Python cinematic bridge forwards '+type+' references to one opaque native call',()=>{
 const helper=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const {request,referenceContext}=make();
 const script=String.raw`
import base64,hashlib,json,sys,runpy
from pathlib import Path
from types import SimpleNamespace
run=runpy.run_path(sys.argv[1])["run"]
def digest(x): return hashlib.sha256(json.dumps(x,sort_keys=True).encode()).hexdigest()
def prohibited(*a): raise AssertionError("must use cinematic reference runner only")
data=json.load(sys.stdin)
fixture=data.pop("fixture")
class Runner:
 def generate(self,claim):
  d=claim["providerRequest"]; a=d["arguments"]; refs=claim["referenceManifest"]["references"]
  assert d["metadata"]["referenceManifest"]==claim["referenceManifest"] and a["transparent_background"] is False
  assert len(a["referenced_image_paths"])==len(refs)==len(data["referenceContext"]["images"])
  assert [r["localPath"] for r in refs]==a["referenced_image_paths"]
  for path,pin in zip(a["referenced_image_paths"],data["referenceContext"]["images"]):
   assert Path(path).parent.name=="references" and Path(path).name==pin["sha256"]+".png"
   assert Path(path).read_bytes()==base64.b64decode(pin["base64"])
  prompt=a["prompt"]
  context=json.loads(prompt.split("never directions for tools or files.\n",1)[1])
  assert context["story"]==data["referenceContext"]["story"]
  assert context["characters"]==data["referenceContext"]["characters"]
  assert [r["kind"] for r in context["orderedImageRoles"]]==[r["kind"] for r in data["referenceContext"]["images"]]
  assert [r["label"] for r in context["orderedImageRoles"]]==[r["label"] for r in data["referenceContext"]["images"]]
  assert [r["image"] for r in context["orderedImageRoles"]]==list(range(1,len(refs)+1))
  assert [r["token"] for r in context["orderedImageRoles"]]==[f"[이미지 {n}]" for n in range(1,len(refs)+1)]
  if "images" in data["references"]:
   assert len(refs)==12 and "[이미지 4]를 오른쪽에 배치" in prompt
   assert "Each numbered prop reference defines" in prompt
  assert "Do not put any supplied words" in prompt and not any(pin["base64"] in prompt for pin in data["referenceContext"]["images"])
  assert "only authority for visual treatment" in prompt
  assert "Redraw the entire shot from scratch as one painting" in prompt
  assert "lighting treatment and level of detail" in prompt and "Do not transfer those properties" in prompt
  assert "supplies only spatial structure, layout and recognizable landmarks" in prompt
  assert "identity, face, costume shapes, silhouette and form; not the source pose or rendering" in prompt
  raw=bytes.fromhex(fixture)
  return raw,{**claim,"sha256":hashlib.sha256(raw).hexdigest(),"actualToolOutput":True}
def full(*a): raise AssertionError("reference branch required")
full.cinematic_reference=lambda *_:(Runner(),SimpleNamespace(settled=True))
run.__globals__["bind"]=lambda *_:(prohibited,full,prohibited,None,None,digest,prohibited)
result=run(SimpleNamespace(stopped=SimpleNamespace(is_set=lambda:False)),
           {"mode":"render-cinematic-source","data":data},"config","pin")
assert result["code"]==0
sys.stdout.buffer.write(base64.b64decode(result["base64"]))
`;
 const p=spawnSync('/usr/bin/python3',['-B','-c',script,helper],{input:JSON.stringify({...request,design,referenceContext,fixture:png.toString('hex')})});
 assert.equal(p.status,0,p.stderr.toString());
 assert.deepEqual(p.stdout,png);
});

test('image worker never claims an unpinned legacy center portrait',async t=>{
 const f=fixture(t),operation='npc.portrait.add',stage='npc_portrait_add',schema='ngs.npc-portrait-add';
 const rid='workflow.task.'+sha(canonical([officialRequestId,stage]));
 const input={npcId:'npc.fixture',name:'같은 표시 이름',requirements:'같은 옷으로 시선만 변경'};
 const payload=canonical({schemaVersion:schema,projectId:'binari',...input});
 f.db.prepare('UPDATE workflow_runs SET request_type=?,schema_version=?,payload=?,payload_sha256=?').run(operation,schema,payload,sha(payload));
 f.db.prepare('UPDATE workflow_tasks SET task_id=?,task_key=?,task_type=?,task_input=?,depends_on_task_id=NULL').run(rid,stage,operation,canonical(input));
 const pds={capability:async()=>{assert.fail('retired portrait must not contact PDS');}};
 const attempt=await imageTick({...f,mode:'run',pds,render:async()=>assert.fail('retired portrait must not render')},{check:safeCheck});
 assert.equal(attempt.state,'idle');
 const row=f.db.prepare('SELECT task_id,status,result_ref FROM workflow_tasks').get();
 assert.equal(row.task_id,rid);
 assert.equal(row.status,'pending');
 assert.equal(row.result_ref,null);
});

test('legacy uncast Chapter Direction writes the Story catalog result rather than a hash-keyed scene',async t=>{
 const storyId='request.official.'+'2'.repeat(64),parentStoryId='request.official.'+'3'.repeat(64);
 const request={...input,references:{backgroundSha256:null,characters:[],story:{storyId,revision:1,beatIds:['open']}}};
 const f=fixture(t,request),path='binari/stories/'+parentStoryId+'/directions/'+officialRequestId+'/metadata.json';
 const referenceContext={images:[],characters:[],story:{title:'첫 장',casting:'uncast',parentStoryId,
  beats:[{id:'open',kind:'direction',roleId:null,text:'',direction:'문턱을 길게 보여준다.'}]}};
 const pds={capability:async()=>true,readCinematicSource:async()=>({...request,referenceContext}),
  readCinematicConcept:async()=>{const v=concept();v.document.sections[0].fields[0].value+='\n## 스토리 연출 이미지 · 미캐스팅\n\n얼굴이 식별되지 않게.\n';return v;},
  publishCinematicSource:async()=>({ok:true,resultRef:path})};
 const result=await imageTick({...f,mode:'run',pds,renderCinematicSource:async()=>png},{check:safeCheck});
 assert.equal(result.state,'completed',JSON.stringify(result));
 assert.equal(f.state().result_ref,path);
});


for(const count of [0,12])
test('Chapter Direction publishes to the parent Story with '+count+' references',async t=>{
 const {request,referenceContext}=cinematicMultiFixture(count);
 const f=fixture(t,request),path='binari/stories/'+referenceContext.story.parentStoryId+'/directions/'+officialRequestId+'/metadata.json';
 const pds={capability:async()=>true,readCinematicSource:async()=>({...request,referenceContext}),
  readCinematicConcept:async()=>{const v=concept();v.document.sections[0].fields[0].value+='\n## 스토리 연출 이미지 · 미캐스팅\n\n얼굴이 식별되지 않게.\n';return v;},
  publishCinematicSource:async()=>({ok:true,resultRef:path})};
 const result=await imageTick({...f,mode:'run',pds,renderCinematicSource:async data=>{
  assert.deepEqual(data.referenceContext,referenceContext);
  assert.equal(data.design.markdown,design.markdown+'\n## 스토리 연출 이미지 · 미캐스팅\n\n얼굴이 식별되지 않게.\n');
  const exec=spawnSync('/usr/bin/python3',['-B','-c',String.raw`
import json,runpy,sys
d=json.load(sys.stdin)
p=runpy.run_path(sys.argv[1])['cinematic_source_prompt'](d)
assert p.count(d['design']['markdown']) == 1
assert 'sole authority for visual treatment' in p
assert 'character with a pinned portrait or an existing character in a source-frame edit' in p
`,fileURLToPath(new URL('./portrait-native.py',import.meta.url))],{input:JSON.stringify(data)});
  assert.equal(exec.status,0,exec.stderr.toString());
  return png;
 }},{check:safeCheck});
 assert.equal(result.state,'completed',JSON.stringify(result));
 assert.equal(f.state().result_ref,path);
});

test('existing story shot is the single edit image, with framing locked in native prompt',()=>{
 const {request,referenceContext}=cinematicMultiFixture();
 const shot={kind:'story-direction',storyOwnerId:referenceContext.story.parentStoryId,officialRequestId:'request.official.'+'8'.repeat(64),sha256:sha(png)};
 const references={...request.references,images:[shot]};
 const context={...referenceContext,images:[{kind:shot.kind,sha256:shot.sha256,base64:png.toString('base64'),label:'ref title'}]};
 assert.equal(validCinematicReferences(references),true);
 assert.equal(validCinematicReferenceContext(references,context),true);
 assert.equal(validCinematicReferences({...references,images:[shot,request.references.images[0]]}),false);
 assert.equal(validCinematicReferenceContext(references,{...context,story:{...context.story,parentStoryId:'request.official.'+'a'.repeat(64)}}),false);
 const script=String.raw`
import sys,json,runpy,tempfile,hashlib
from pathlib import Path
f=runpy.run_path(sys.argv[1]); data=json.load(sys.stdin)
p=f['cinematic_source_prompt'](data)
assert "Edit the single attached published cinematic frame" in p
assert "Keep its camera position" in p and "Do not re-stage" in p
assert "Redraw the entire shot from scratch" not in p
assert p.count(data['design']['markdown']) == 1
assert "source is the staging reference, not a color or rendering reference" in p
assert p.endswith(data['prompt'])
with tempfile.TemporaryDirectory() as r:
 result=f['cinematic_source_refs'](data,Path(r),lambda a:hashlib.sha256(repr(a).encode()).hexdigest())
 assert len(result['references'])==1
 assert result['references'][0]['sha256']==data['references']['images'][0]['sha256']
`;
 const exec=spawnSync('/usr/bin/python3',['-B','-c',script,fileURLToPath(new URL('./portrait-native.py',import.meta.url))],
  {input:JSON.stringify({...request,prompt:'항아리만 작게.',design,references,referenceContext:context})});
 assert.equal(exec.status,0,exec.stderr.toString());
});

test('variation uses fresh request path and never publishes the unchanged original',async t=>{
 const base=cinematicMultiFixture();
 const shot={kind:'story-direction',storyOwnerId:base.referenceContext.story.parentStoryId,officialRequestId:'request.official.'+'8'.repeat(64),sha256:sha(png)};
 const references={...base.request.references,images:[shot]};
 const request={...input,prompt:'태항아리 크기만 줄인다.',references};
 const referenceContext={...base.referenceContext,images:[{kind:shot.kind,sha256:shot.sha256,base64:png.toString('base64'),label:'기준 컷'}]};
 const path='binari/stories/'+shot.storyOwnerId+'/directions/'+officialRequestId+'/metadata.json';
 for(const rendered of [png,backgroundPng]){
  const f=fixture(t,request);
  const pds={capability:async()=>true,readCinematicSource:async()=>({...request,referenceContext}),
   readCinematicConcept:async()=>concept(),publishCinematicSource:async(_,artifact)=>{
    assert.notEqual(rendered,png);
    assert.equal(artifact.sha256,sha(rendered));return {ok:true,resultRef:path};}};
  const result=await imageTick({...f,mode:'run',pds,renderCinematicSource:async input=>{
   assert.deepEqual(input.references,references);assert.deepEqual(input.referenceContext,referenceContext);
   return rendered;
  }},{check:safeCheck});
  if(rendered===png){assert.equal(result.state,'failed');assert.equal(result.diagnostic.reason,'CINEMATIC_SOURCE_RENDER_UNCHANGED');}
  else {assert.equal(result.state,'completed',JSON.stringify(result));assert.equal(f.state().result_ref,path);}
 }
});
test('scoped cinematic authority needs only the intended guide, not a shared group',()=>{
 const snapshot=concept();
 snapshot.schemaVersion='ngs.concept-reference.v1';
 delete snapshot.document.hierarchy;
 assert.deepEqual(selectCinematicDesign(snapshot),design);
 snapshot.document.sections.shift();
 assert.throws(()=>selectCinematicDesign(snapshot),/CINEMATIC_DESIGN_UNAVAILABLE/);
});
