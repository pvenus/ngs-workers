import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {deflateSync,crc32} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {inspectAssemblyPng} from './assembly-prop-png.mjs';
import {assemblyPropOperation,assemblyPropCreate,assemblyPropMaster,assemblyPropTaskId,assemblyPropImagePrompt,isOrthographicAssemblyMaster,runAssemblyPropImage} from './assembly-prop-worker.mjs';
import {selectImageTasks,parseImageArgs} from './image-runner.mjs';
import {localPorts} from './local-ports.mjs';
import {startAssemblyPropRuntimeProof} from './background-layer-runtime-proof.mjs';

function png(fill,{w=400,h=320}={}){
 const chunk=(type,data)=>{
  const out=Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length);out.write(type,4);data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,out.length-4)),out.length-4);
  return out;
 };
 const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=6;
 // PNG Sub filtering tests reconstruction, not just raw unfiltered alpha.
 const pixels=Buffer.alloc((1+w*4)*h);
 for(let y=0;y<h;y++){
  const off=y*(1+w*4);pixels[off]=1;let previous=0;
  for(let x=0;x<w;x++){
   const a=fill(x,y)?255:0;
   pixels[off+4+4*x]=(a-previous)&255;
   previous=a;
  }
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
const reference=png((x,y)=>y>100&&x>100);
const original=png((x,y)=>x>110&&x<285&&y>100&&y<270);
const sheet=png((x,y)=>((x>35&&x<175)||(x>230&&x<353))&&y>70&&y<265);
const crossing=png((x,y)=>x>35&&x<353&&y>70&&y<265);
const packed=raw=>({sha256:sha(raw),assetId:sha(raw)+'.png',base64:raw.toString('base64')});
const oid='request.official.'+'a'.repeat(64),tid=i=>assemblyPropTaskId(oid,i),roles=['original','sprite-sheet'];
const markdown='# 조립 프랍 디자인 설계\n동일한 한옥 재질.';
const design={categoryId:assemblyPropMaster,markdown,sha256:sha(markdown)};
const parent={schemaVersion:'ngs.prop-assembly-generate.v1',projectId:'binari',name:'산속 폐가 · 지붕',propKind:'roof',
 requirements:'잿빛 기와를 사용합니다.',reference:{itemId:'background.layers.'+'b'.repeat(64),revision:1,artifactKind:'near-01',sha256:sha(reference)}};
const bundle='prop.assembly.'+sha(canonical([assemblyPropCreate,oid]));
const ref=i=>'binari/cinematics/assembly-props/'+bundle+'/versions/'+oid+'/0'+i+'-'+roles[i]+'.json';
function fixture(t){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'assembly-prop-test-'))),dbPath=join(dir,'test.sqlite');
 const db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
  request_type TEXT,project_id TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,reason TEXT);
  CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_key TEXT,task_type TEXT,worker_type TEXT,
  status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,result_ref TEXT,task_input TEXT,depends_on_task_id TEXT,
  retry_limit INTEGER DEFAULT 3,portrait_read_owner_pid INTEGER,save_started_at INTEGER);`);
 const body=canonical(parent);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,?,'binari',?,?,?,null)")
   .run(oid,assemblyPropCreate,parent.schemaVersion,body,sha(body));
 for(const [i,role] of roles.entries())db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id) VALUES(?,?,?,?,'image','pending',?,?)")
  .run(tid(i),oid,'prop_assembly_render_'+i,assemblyPropOperation,canonical({index:i,id:role,role}),i?tid(0):null);
 const commands=[];
 function index(claim){return claim.taskId===tid(0)?0:1;}
 function proof(i,encoded){
  return {schemaVersion:'ngs.prop-assembly-published.v1',status:'published',parentId:oid,bundleId:bundle,index:i,path:ref(i),
    sha256:encoded.sha256,originalSha256:i?sha(original):null,masterSha256:design.sha256,width:400,height:320,alpha:'transparency'};
 }
 const pds={
  readAssemblyProp:async claim=>{
   const i=index(claim),r=roles[i];
   assert.equal(db.prepare('SELECT status FROM workflow_tasks WHERE task_id=?').get(tid(i)).status,'running');
   commands.push(['read',i]);
   return {input:{bundleId:bundle,parentId:oid,index:i,id:r,role:r,name:parent.name,propKind:parent.propKind,
      requirements:parent.requirements,originalSha256:i?sha(original):null,masterSha256:design.sha256},
    design,reference:packed(i?original:reference)};
  },
  publishAssemblyProp:async (claim,out)=>{const i=index(claim);commands.push(['publish',i]);return proof(i,out);},
  reconcileAssemblyProp:async()=>null,recoverAssemblyProp:async()=>null,
 };
 const run=(i,render,overrides={})=>runAssemblyPropImage({dbPath,officialRequestId:oid,taskId:tid(i),
   pds:{...pds,...overrides},renderAssemblyProp:render});
 return {db,dbPath,pds,commands,proof,run};
}
test('official original is claimed first; exact its PNG binds a later sequential sprite-sheet publication',async t=>{
 const {dbPath,commands,run}=fixture(t);
 assert.equal(parseImageArgs(['--execute','--db',dbPath,'--official-request-id',oid,'--task-id',tid(0),'--operation',assemblyPropOperation]).operation,assemblyPropOperation);
 assert.deepEqual(selectImageTasks(dbPath),[{taskId:tid(0),officialRequestId:oid,operation:assemblyPropOperation}]);
 assert.equal((await run(1,()=>{throw Error('premature');})).state,'not_claimable');
 const first=await run(0,input=>{
  assert.equal(input.reference.sha256,sha(reference));
  assert.match(input.prompt,/style reference for palette/);
  assert.match(input.prompt,/one complete isolated structural prop/);
  return original;
 });
 assert.deepEqual(first,{state:'completed',taskId:tid(0),resultRef:ref(0)});
 assert.equal(selectImageTasks(dbPath)[0].taskId,tid(1));
 assert.equal((await run(1,input=>{
  assert.equal(input.reference.sha256,sha(original));
  assert.match(input.prompt,/left fixed-view silhouette.*right angled depth-return part/);
  assert.match(input.prompt,/exact approved original/);return sheet;
 })).resultRef,ref(1));
 assert.deepEqual(commands,[['read',0],['publish',0],['read',1],['publish',1]]);
});
test('bad alpha, center crossing and an empty cell never publish or alter the completed original',async t=>{
 assert.throws(()=>inspectAssemblyPng(png(()=>true),{role:'original'}),/TRUE_ALPHA_REQUIRED/);
 assert.throws(()=>inspectAssemblyPng(crossing,{role:'sprite-sheet'}),/SHEET_CENTER_NOT_CLEAR/);
 assert.throws(()=>inspectAssemblyPng(png((x,y)=>x>20&&x<180&&y>5),{role:'sprite-sheet'}),/SHEET_EMPTY_CELL/);
 assert.throws(()=>inspectAssemblyPng(png((x,y)=>x>20&&x<180&&y>5,{w:401}),{role:'sprite-sheet'}),/EQUAL_COLUMNS/);
 const {db,run,commands}=fixture(t);
 await run(0,()=>original);
 assert.deepEqual(await run(1,()=>crossing),{state:'failed',taskId:tid(1),code:'PROP_ASSEMBLY_SHEET_CENTER_NOT_CLEAR'});
 assert.equal(db.prepare('SELECT result_ref FROM workflow_tasks WHERE task_id=?').get(tid(0)).result_ref,ref(0));
 assert.deepEqual(commands,[['read',0],['publish',0],['read',1]]);
});
test('wrong pinned reference and true native policy block never create substitute files',async t=>{
 const {db,pds,run}=fixture(t);
 let rendered=false;
 const bad=await run(0,()=>{rendered=true;return original;},{readAssemblyProp:async claim=>({...await pds.readAssemblyProp(claim),reference:packed(sheet)})});
 assert.equal(bad.state,'failed');assert.equal(rendered,false);
 db.prepare("UPDATE workflow_tasks SET status='pending' WHERE task_id=?").run(tid(0));
 const blocked=await run(0,()=>{throw Object.assign(Error('WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED'),{blockReason:'policy_blocked'});});
 assert.equal(blocked.code,'WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED');
 assert.match(db.prepare('SELECT blocked_detail FROM workflow_tasks WHERE task_id=?').get(tid(0)).blocked_detail,/policy_blocked$/);
});
test('uncertain publication reconciles with exact digest, with no duplicate publish or generation',async t=>{
 const {run,proof}=fixture(t);
 let pub=0,reconcile=0,execution=0;
 const done=await run(0,()=>{execution++;return original;},{
  publishAssemblyProp:async()=>{pub++;throw Error('uncertain');},
  reconcileAssemblyProp:async()=>{reconcile++;return proof(0,packed(original));},
 });
 assert.equal(done.state,'completed');assert.deepEqual([pub,reconcile,execution],[1,1,1]);
});
test('ports are exact and proof marker uses standard atomic readiness semantics',async t=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'assembly-prop-marker-')));
 const marker=join(dir,'prop-assembly-runtime.json');
 const worker=startAssemblyPropRuntimeProof(dir,{clock:()=>12345});
 t.after(()=>{worker.close();rmSync(dir,{recursive:true,force:true});});
 worker.setReady(true);
 assert.equal(statSync(marker).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(readFileSync(marker,'utf8')),{schemaVersion:'ngs.prop-assembly-runtime.v1',role:'image',pid:process.pid,checkedAt:12345});
 const seen=[];
 const port=localPorts({transport:async input=>{seen.push(input);return {capability:'workflow.prop-assembly-write.v1',createEnabled:true,updateEnabled:true};}});
 assert.equal(await port.capability(undefined,assemblyPropOperation),true);
 const claim={taskId:tid(0)};
 await port.readAssemblyProp(claim);await port.publishAssemblyProp(claim,packed(original));await port.reconcileAssemblyProp(claim);await port.recoverAssemblyProp(claim);
 assert.deepEqual(seen.map(x=>[x.port,x.path,x.method]),['readiness','read','publish','reconcile','recover'].map((n,i)=>[8030,'/v1/assembly-props/ownership/workflow/'+n,i===0?'GET':'POST']));
 worker.setReady(false);assert.throws(()=>statSync(marker),{code:'ENOENT'});
});
test('native instruction enforces pinned design and explicit semantic reference fields',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys,json
m=runpy.run_path(sys.argv[1])
p=json.loads(sys.argv[2])
assert 'master style' in m['assembly_prop_prompt'](p)
try:m['assembly_prop_prompt']({**p,'design':{**p['design'],'markdown':'edited'}})
except ValueError:pass
else:raise AssertionError('incorrect master accepted')
import base64
m['validate_background_reference'](base64.b64decode(p['reference']['base64']),assembly=True)
try:m['validate_background_reference'](base64.b64decode(p['reference']['base64']))
except ValueError:pass
else:raise AssertionError('existing background reference contract was loosened')
`,native,JSON.stringify({title:parent.name,propKind:'roof',role:'original',prompt:'Pinned path.',design,reference:packed(reference)})]);
});

test('prop briefs and the multi-stage master resolve to a single output contract at each stage',()=>{
 const feature={roof:'삼각형 박공',pillar:'사각 목주',wall:'비정형 회색 돌',house:'한식 기와 팔작지붕'};
 const fixture=process.env.ASSEMBLY_PROP_STAGE_FIXTURE
  ?JSON.parse(readFileSync(process.env.ASSEMBLY_PROP_STAGE_FIXTURE,'utf8'))
  :{
   master:'# 조립 프랍 디자인 설계\n\n## 조립 프랍 제작 기준\n\n바랜 먹회색 기와, 갈회색 목재, 탁한 황토의 붓결. 게시된 배경 레이어 레퍼런스는 톤에만 사용한다.\n\n## 입체 원본과 시트\n\n먼저 배경 레이어와 어울리는 원본을 제작한다. PNG 시트는 나란한 두 칸으로 구성한다.\n\n## 시트 검수\n\n두 면을 비교한다.\n',
   requirements:Object.fromEntries(Object.entries(feature).map(([kind, detail])=>[kind,
    detail+' 형태와 재질을 유지한다. 원본의 구조·재질만 이어받아 두 칸의 파츠 시트로 다시 그린다. 시트 왼쪽은 고정 면, 오른쪽은 깊이 면이며, 겹치지 않게 분리한다.']))
  };
 assert.match(fixture.master,/## 입체 원본과 시트/);
 assert.match(fixture.master,/## 시트 검수/);
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const inputs=Object.entries(fixture.requirements).flatMap(([propKind,requirements])=>
  ['original','sprite-sheet'].map(role=>({
   title:'비나리 '+propKind,propKind,role,prompt:assemblyPropImagePrompt({propKind,role,requirements}),
   design:{categoryId:assemblyPropMaster,markdown:fixture.master,sha256:sha(fixture.master)},
   reference:packed(role==='original'?reference:original),
  })));
 const prompts=JSON.parse(execFileSync('python3',['-B','-c',String.raw`
import json,runpy,sys
assemble=runpy.run_path(sys.argv[1])['assembly_prop_prompt']
print(json.dumps([assemble(item) for item in json.load(sys.stdin)],ensure_ascii=False))
`,native],{input:JSON.stringify(inputs)}));
 for(let i=0;i<inputs.length;i++){
  const {role,propKind}=inputs[i],prompt=prompts[i];
  assert.ok(prompt.includes(feature[propKind]));
  assert.match(prompt,/바랜 먹회색 기와, 갈회색 목재, 탁한 황토/);
  assert.doesNotMatch(prompt,/입체 원본과 시트|시트 검수|먼저 배경 레이어와 어울리는|게시된 배경 레이어 레퍼런스/);
  if(role==='original'){
   assert.match(prompt,/one complete isolated structural prop.*style reference/);
   assert.doesNotMatch(prompt,/two equal columns|left cell|시트 왼쪽|두 칸의 파츠 시트|PNG 시트는/i);
  }else{
   assert.match(prompt,/two equal columns.*exact approved original/);
   assert.match(prompt,/x=4–39%.*x=61–96%.*x=40–60%.*empty alpha-zero space/);
   assert.match(prompt,/never using the middle fifth for a roof overhang, beam, paving or connecting stroke/);
   assert.match(prompt,/시트 왼쪽은 고정 면/);
   assert.doesNotMatch(prompt,/pinned background layer/i);
  }
 }
});

test('structural part directives override whole wall and house instructions in both phases',()=>{
 const cases=[
  ['wall-cap','wall',/no wall body/],['wall-base','wall',/no coping, roof or tiles/],
  ['house-roof','house',/no columns, walls, doors or foundation/],['house-base','house',/no roof, eaves or tiles/],
 ];
 for(const [part,propKind,exclusion] of cases){
  const requirements=`[assembly-part:${part}]\nMuted gray reference texture.`;
  for(const role of ['original','sprite-sheet']){
   const prompt=assemblyPropImagePrompt({propKind,role,requirements});
   assert.match(prompt,exclusion);
   assert.match(prompt,/Muted gray reference texture/);
   assert.doesNotMatch(prompt,/\[assembly-part:|including its facade, visible side, roof, and foundation|stone-and-plaster compound wall with dark tile coping|matching short return only\. Keep/);
   if(role==='sprite-sheet')assert.match(prompt,/Left cell:.*Right cell:/);
  }
 }
 assert.throws(()=>assemblyPropImagePrompt({propKind:'house',role:'original',requirements:'[assembly-part:wall-base]\nprompt'}),/PROP_ASSEMBLY_PART_INVALID/);
 assert.throws(()=>assemblyPropImagePrompt({propKind:'wall',role:'original',requirements:'[assembly-part:unrecognized]'}),/PROP_ASSEMBLY_PART_INVALID/);
});

test('a split sheet does not inherit the source original aspect or intended display pixels as layout',()=>{
 const requirements='[assembly-part:house-roof]\nPaint archaic tiles. 생성 해상도 설계: 2:1 원본. 숫자는 투명 여백을 제외한 게임용 도안의 목표 판독 크기 640px. 기와는 단순화한다.';
 const sheet=assemblyPropImagePrompt({propKind:'house',role:'sprite-sheet',requirements});
 assert.match(sheet,/3:1.*center third completely transparent/);
 assert.doesNotMatch(sheet,/2:1 원본|640px/);
 assert.match(sheet,/Paint archaic tiles/);
 assert.match(sheet,/기와는 단순화/);
 assert.match(assemblyPropImagePrompt({propKind:'house',role:'original',requirements}),/2:1 원본/);
});

test('canonical orthographic guide controls the original and sheet, not the user supplied title',()=>{
 const marker='# 조립 프랍 디자인 설계\n\n## 직교 전개 규격\n\n**규격:** `assembly-prop-orthographic-v1`\n\n## 검수\n';
 assert.equal(isOrthographicAssemblyMaster(marker),true);
 assert.equal(isOrthographicAssemblyMaster('## 무관함\nassembly-prop-orthographic-v1\n'),false);
 assert.equal(isOrthographicAssemblyMaster('## 직교 전개 규격\nsome words\n## other\nassembly-prop-orthographic-v1'),false);
 const p={propKind:'pillar',role:'original',requirements:'잿빛 한옥 목주'};
 assert.match(assemblyPropImagePrompt(p,marker),/ONE orthographic FRONT ELEVATION/);
 assert.match(assemblyPropImagePrompt(p),/three-quarter view that explains/);
 const sheet=assemblyPropImagePrompt({...p,role:'sprite-sheet'},marker);
 assert.match(sheet,/pure 90-degree side elevation/);
 assert.match(sheet,/identical highest and lowest Y coordinates/);
 assert.match(sheet,/center third is empty alpha/);
 assert.doesNotMatch(sheet,/angled depth-return|shallow return/);
});

test('orthographic pillar sheets enforce a shared top and baseline without changing the legacy PNG contract',()=>{
 const shape=(offset)=>png((x,y)=>(x>=45&&x<95&&y>=30&&y<275)||
  (x>=260&&x<305&&y>=30+offset&&y<275+offset));
 assert.deepEqual(inspectAssemblyPng(shape(0),{role:'sprite-sheet',alignedElevations:true}),
  {width:400,height:320,alpha:'transparency'});
 assert.throws(()=>inspectAssemblyPng(shape(27),{role:'sprite-sheet',alignedElevations:true}),/ELEVATIONS_NOT_ALIGNED/);
 assert.equal(inspectAssemblyPng(shape(27),{role:'sprite-sheet'}).width,400);
});

test('orthographic original strips competing side instructions and the native handoff does not force a viewpoint',()=>{
 const source='# 조립 프랍 디자인 설계\n\n## 직교 전개 규격\nassembly-prop-orthographic-v1\n';
 const brief='사각 목주와 잿빛 돌초석. 정면은 목재 절단면이고, 측면은 목주의 동쪽 면이다. 한쪽 면의 좁은 폭만 다를 수 있다.';
 const original=assemblyPropImagePrompt({propKind:'pillar',role:'original',requirements:brief},source);
 assert.match(original,/잿빛 돌초석/);assert.doesNotMatch(original,/측면은|한쪽 면의|절단면/);
 const sheet=assemblyPropImagePrompt({propKind:'pillar',role:'sprite-sheet',requirements:brief},source);
 assert.match(sheet,/목재 바깥면.*측면은/);
 const runner=readFileSync(new URL('./portrait-native.py',import.meta.url),'utf8');
 assert.match(runner,/The render prompt alone defines the current output and viewing angle/);
 assert.doesNotMatch(runner,/for the dimensional original/);
});
