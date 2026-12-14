import assert from "node:assert/strict";
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('layer native prompt enforces mode, same-original reference, and exact master bytes',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n원본의 명암을 유지한다.'
master={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc',
        'markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
origin={'title':'폐가','prompt':'고정 카메라 원본','design':master,'role':'original','originalSha256':None}
assert 'whole canvas opaque' in prompt(origin)
pin='a'*64
layer={**origin,'role':'near','originalSha256':pin,'reference':{'sha256':pin}}
assert 'genuine alpha' in prompt(layer)
assert 'whole canvas opaque' in prompt({**layer,'role':'far'})
for bad in ({**origin,'reference':None},{**layer,'originalSha256':'b'*64},{**layer,'previousSha256':pin},
            {**layer,'design':{**master,'markdown':md+'tampered'}}):
    try: prompt(bad)
    except ValueError: pass
    else: raise AssertionError('incorrect input was admitted')
`,native],{stdio:'pipe'});
});

test('layer output recovery requires one exact proven call and the PNG under the same thread',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import json,runpy,sys,tempfile
from pathlib import Path
m=runpy.run_path(sys.argv[1])
recover=m['recover_layer_cli_result']
t='01234567-8123-4123-8123-0123456789ab'
c='exec-0123456789ab'
class Runner:
 def __init__(self,p):self.output_roots=((p,p),);self.checked=0
 def verify_arguments(self,claim,events):
  if claim!='pinned':raise ValueError('mismatch')
  self.checked+=1
def make():return {'state':'blocked','error':'IMAGE_TOOL_OUTPUT_UNVERIFIED','outputPath':''}
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp).resolve()
 events=root/'events.jsonl';events.write_text(json.dumps({'type':'thread.started','thread_id':t})+'\n')
 events.with_name('stderr.log').write_text('trusted fixture')
 (root/t).mkdir()
 another=root/'11111111-1111-1111-1111-111111111111';another.mkdir()
 (another/(c+'.png')).write_bytes(b'x'*100)
 output=root/t/(c+'.png')
 runner=Runner(root)
 def forbidden(claim,calls):
  result=make()
  try:recover(runner,claim,result,events,lambda *_:calls)
  except ValueError:assert result['state']=='blocked'
  else:raise AssertionError('unproven image recovered')
 forbidden('pinned',[c]) # Same call ID in another thread is not enough.
 output.write_bytes(b'x'*100)
 forbidden('tampered',[c])
 forbidden('pinned',[c,'exec-111111111111'])
 result=make()
 recover(runner,'pinned',result,events,lambda *_:[c])
 assert result=={'state':'generated','error':'','outputPath':str(output)}
 result={**make(),'error':'IMAGE_POLICY_BLOCKED'}
 recover(runner,'pinned',result,events,lambda *_:None)
 assert result['state']=='blocked'
 output.unlink();output.symlink_to(another/(c+'.png'))
 forbidden('pinned',[c])
`,native],{stdio:'pipe'});
});

test('depth planes are independently painted from a shared visual reference, not extracted',async()=>{
 const {layerPrompt}=await import('./background-layer-worker.mjs');
 const prompt=(role,index)=>layerPrompt({role,index,direction:'카메라 기준 장면'});
 assert.match(prompt('original',0),/three new coordinated environment paintings/);
 for(const [i,role] of ['far','middle','near'].entries()){
  const text=prompt(role,i+1);
  assert.match(text,/one new companion environment layer from scratch/);
  assert.match(text,/projection, horizon, scene direction, palette, light and brushwork/);
  assert.match(text,/Do not extract, mask, trace, clone pixels/);
  assert.match(text,/Do not duplicate a large object/);
 }
 assert.match(prompt('far',1),/opaque distant environment/);
 assert.match(prompt('middle',2),/connects the remote scenery to the playable area/);
 assert.match(prompt('near',3),/do not fill space with a large isolated prop/);
 assert.match(prompt('near',3),/true empty alpha/);
});

test('split-six native prompts admit only fixed role pairs and use the pinned depth original for one new plane',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\nUnrelated multi-stage production directions.'
design={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,
        'sha256':hashlib.sha256(md.encode()).hexdigest()}
pin='a'*64
for split,role,detail in [
 ('sky','far','every canvas edge'),('distant-scenery','middle','Omit sky and clouds'),
 ('near-backdrop','middle','behind the playable middle layer'),('middle-background','middle','environment behind the playable props'),('middle-path','middle','MIDDLE GROUND ONLY'),('middle-props','middle','immediate contact area'),
 ('near-path','near','NEAR GROUND ONLY'),('near-props','near','NEAR PROP SILHOUETTES ONLY'),
]:
 val={'title':'산문','prompt':'먹빛을 유지한다.', 'design':design,'splitRole':split,'role':role,
      'originalSha256':pin,'reference':{'sha256':pin}}
 out=prompt(val)
 assert detail in out
 if split=='middle-background':
  assert 'not a fixed list of objects' in out and 'through occlusions' in out and 'remote scenery' in out
 elif split=='middle-props':
  assert 'genuine transparent PNG alpha' in out and 'Do not reproduce the full walkable zone' in out
 elif split in ('middle-path','near-path','near-props'):
  assert out.startswith('OUTPUT CONTRACT:') and 'not a reference to copy wholesale' in out
  assert 'takes priority over compositional fidelity' in out and out.index('OUTPUT CONTRACT:') < out.index('[Notes for allowed content only]')
 else:
  assert 'original of this depth band' in out and 'not the whole scene' in out
 if split not in ('middle-props','middle-background'):assert ('whole canvas opaque' if split=='sky' else 'genuine alpha') in out
 assert 'Unrelated multi-stage production directions' not in out
 for bad in ({**val,'splitRole':'wrong'}, {**val,'splitRole':[]},{**val,'role':'original'},
             {**val,'aspectRatio':'2:1'},{**val,'originalSha256':'b'*64},
             {**val,'design':{**design,'markdown':md+'tampered'}}):
  try:prompt(bad)
  except ValueError:pass
  else:raise AssertionError('wrong six-layer input accepted')
`,native],{stdio:'pipe'});
});

test('split-six ledger adopts only the original, then renders and verifies each pinned plane sequentially',async t=>{
 const {chmodSync,mkdtempSync,realpathSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {DatabaseSync}=await import('node:sqlite');
 const {deflateSync,crc32}=await import('node:zlib');
 const {canonical,sha}=await import('./vendor/planner-f24d23a/envelope.mjs');
 const {splitLayerSlots,validateLayer,layerCreateType,layerCreateSchema,layerUpdateType,layerUpdateSchema,
  layerMasterConceptId,layerImageType,layerImageSchema,layerChildKey,layerManifest,layerSetId}=await import('./background-layer-envelope.mjs');
 const {runBackgroundLayerImage,nextBackgroundLayerImage}=await import('./background-layer-worker.mjs');
 function png(tone,opaque){
  const [w,h]=[2560,1440],width=1+4*w;
  const chunk=(name,data)=>{
   const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(name,4);data.copy(b,8);
   b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;
  };
  const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=6;
  const scanline=Buffer.alloc(width);
  for(let x=0;x<w;x++){scanline[1+4*x]=tone;scanline[4+4*x]=opaque||x>w/2?255:0;}
  const pixels=Buffer.alloc(width*h);for(let y=0;y<h;y++)scanline.copy(pixels,y*width);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
 }
 const source=[png(1,true),png(2,true),png(3,false),png(4,false)],sourceIndex=[0,1,1,2,2,3,3];
 const output=[source[0],...splitLayerSlots.map((_,i)=>png(10+i,i===0))];
 const officialRequestId='request.official.'+'a'.repeat(64),bundleId=layerSetId(officialRequestId);
 const layers=splitLayerSlots.map(([id,role])=>({id,role,direction:'카메라와 톤 기준 보존'}));
 const parent={schemaVersion:layerCreateSchema,projectId:'binari',title:'검증용 산문',scene:'선택된 게시 원본',
  depthGroup:'split-six',reference:{bundleId:'background.layers.'+'b'.repeat(64),officialRequestId:'request.official.'+'c'.repeat(64),sha256:sha(source[0])},layers};
 assert.equal(validateLayer(layerCreateType,parent),parent);
 assert.throws(()=>validateLayer(layerCreateType,{...parent,aspectRatio:'2:1'}),/INVALID/);
 assert.throws(()=>validateLayer(layerCreateType,{...parent,layers:layers.slice(1)}),/INVALID/);
 assert.throws(()=>validateLayer(layerCreateType,{...parent,layers:layers.toReversed()}),/INVALID/);
 assert.throws(()=>validateLayer(layerUpdateType,{...parent,schemaVersion:layerUpdateSchema,targetId:bundleId,expectedRevision:1}),/INVALID/);

 const all=[{id:'original',role:'original',direction:parent.scene},...layers];
 const tid=i=>'workflow.task.'+sha(canonical([officialRequestId,'background.layer.render-image',i,all[i].id]));
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'six-bg-test-'))),dbPath=join(dir,'workflow.sqlite');
 const db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,registered_at INTEGER,
   request_type TEXT,project_id TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,reason TEXT);
  CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_key TEXT,task_type TEXT,worker_type TEXT,
   status TEXT,retry_count INTEGER DEFAULT 0,updated_at INTEGER DEFAULT 1,result_ref TEXT,task_input TEXT,depends_on_task_id TEXT,
   retry_limit INTEGER DEFAULT 30);`);
 const body=canonical(parent);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',1,?,'binari',?,?,?,null)")
   .run(officialRequestId,layerCreateType,parent.schemaVersion,body,sha(body));
 for(const [i,{id,role}] of all.entries()){
  db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id) VALUES(?,?,?,?,'image','pending',?,?)")
    .run(tid(i),officialRequestId,'background_layer_render_'+i,layerImageType,canonical({index:i,id,role}),i?tid(i-1):null);
 }
 const markdown='# 배경(레이어) 디자인 설계\n고정 카메라';
 const design={categoryId:layerMasterConceptId,markdown,sha256:sha(markdown)};
 let selected,indexReads=[],published=[],rendered=[];
 const originalHash=i=>i?sha(source[sourceIndex[i]]):null;
 const packed=raw=>({sha256:sha(raw),assetId:sha(raw)+'.png',base64:raw.toString('base64')});
 const pds={
  readBackgroundLayer:async claim=>{
   const i=selected;assert.equal(claim.taskId,tid(i));indexReads.push(i);
   return {input:{...all[i],schemaVersion:layerImageSchema,projectId:'binari',parentId:officialRequestId,bundleId,
     index:i,title:parent.title,masterConceptId:design.categoryId,masterSha256:design.sha256,originalSha256:originalHash(i),
     previousSha256:i<=1?originalHash(i):sha(output[i-1])},design,reference:packed(source[sourceIndex[i]])};
  },
  publishBackgroundLayer:async (claim,encoded)=>{
   const i=selected;assert.equal(claim.taskId,tid(i));assert.equal(encoded.sha256,sha(output[i]));published.push(i);
   const {id,role}=all[i];
   return {schemaVersion:'ngs.background-layer-published.v1',status:'published',childKey:layerChildKey(officialRequestId,i),
    parentId:officialRequestId,bundleId,index:i,path:layerManifest(bundleId,officialRequestId,i,id),sha256:encoded.sha256,
    originalSha256:originalHash(i),masterSha256:design.sha256,width:2560,height:1440,
    alpha:['original','far'].includes(role)?'opaque':'transparency'};
  },
  reconcileBackgroundLayer:async ()=>null,
 };
 const run=i=>runBackgroundLayerImage({dbPath,officialRequestId,taskId:tid(i),pds,renderBackgroundLayer:input=>{
  assert.equal(input.splitRole,all[i].id);assert.equal(input.originalSha256,originalHash(i));assert.equal(input.reference.sha256,originalHash(i));
  assert.match(input.prompt,/single selected plane only/);rendered.push(input.splitRole);return output[i];
 }});
 assert.equal((await run(1)).state,'not_claimable');
 for(const [i,{id}] of all.entries()){
  selected=i;assert.equal(nextBackgroundLayerImage(dbPath).taskId,tid(i));
  assert.deepEqual(await run(i),{state:'completed',taskId:tid(i),resultRef:layerManifest(bundleId,officialRequestId,i,id)});
 }
 assert.deepEqual(indexReads,[0,1,2,3,4,5,6]);assert.deepEqual(published,indexReads);
 assert.deepEqual(rendered,layers.map(x=>x.id));assert.equal(nextBackgroundLayerImage(dbPath),null);

 // Lost ACK is not proof of failure. Only PDS may confirm the exact row was
 // not published and release it; an inconclusive recovery keeps it protected.
 selected=6;
 const reopen=()=>db.prepare("UPDATE workflow_tasks SET status='pending',result_ref=NULL WHERE task_id=?").run(tid(selected));
 const oldPublish=pds.publishBackgroundLayer;
 pds.publishBackgroundLayer=async()=>{throw Error('fixture save connection lost');};
 pds.recoverBackgroundLayer=async claim=>{assert.equal(claim.taskId,tid(selected));throw Error('fixture PDS unavailable');};
 reopen();
 assert.equal((await run(selected)).state,'save_unconfirmed');
 assert.equal(db.prepare('SELECT status FROM workflow_tasks WHERE task_id=?').get(tid(selected)).status,'running');
 pds.recoverBackgroundLayer=async claim=>{
  assert.equal(claim.taskId,tid(selected));
  assert.equal(db.prepare("UPDATE workflow_tasks SET status='failed' WHERE task_id=? AND updated_at=? AND result_ref IS NULL").run(claim.taskId,claim.claimStamp).changes,1);
  return {state:'failed',taskId:claim.taskId};
 };
 reopen();
 assert.deepEqual(await run(selected),{state:'failed',taskId:tid(selected),code:'BACKGROUND_LAYER_SAVE_NOT_PUBLISHED'});
 assert.equal(db.prepare('SELECT status FROM workflow_tasks WHERE task_id=?').get(tid(selected)).status,'failed');
 pds.publishBackgroundLayer=oldPublish;
 reopen();
 assert.equal((await run(selected)).state,'completed');


 // Runtime discovery, not a direct call to the renderer, must see both
 // independent far replacement tasks and the independent prop replacement.
 const createRun=db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',?,?,'binari',?,?,?,null)");
 const insert=db.prepare("INSERT INTO workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,status,task_input,depends_on_task_id) VALUES(?,?,?,?,'image','pending',?,NULL)");
 const probes=[['far',1,'sky','far'],['far',2,'distant-scenery','middle'],['props',3,'prop-sheet','near']];
 const malformed='request.official.'+'0'.repeat(64),ids={far:'request.official.'+'d'.repeat(64),props:'request.official.'+'e'.repeat(64)};
 const full=probes.map(([, ,id,role])=>({id,role,direction:'선택 레이어만 교체'}));
 createRun.run(malformed,2,layerCreateType,layerCreateSchema,body,sha(body));
 insert.run('workflow.task.'+'0'.repeat(64),malformed,'background_layer_render_1',layerImageType,'{}');
 for(const scope of ['far','props']){
  const replacement={...parent,layers:full,depthGroup:'detail-prop-sheet',schemaVersion:layerUpdateSchema,targetId:bundleId,expectedRevision:1,replaceSection:scope};
  assert.equal(validateLayer(layerUpdateType,replacement),replacement);
  const json=canonical(replacement);createRun.run(ids[scope],scope==='far'?3:4,layerUpdateType,layerUpdateSchema,json,sha(json));
 }
 for(const [scope,index,id,role] of probes){
  const taskId='workflow.task.'+sha(canonical([ids[scope],'background.layer.render-image',index,id]));
  insert.run(taskId,ids[scope],'background_layer_render_'+index,layerImageType,canonical({index,id,role}));
  assert.deepEqual({...nextBackgroundLayerImage(dbPath)},{taskId,officialRequestId:ids[scope]});
  db.prepare("UPDATE workflow_tasks SET status='completed' WHERE task_id=?").run(taskId);
 }
 assert.equal(nextBackgroundLayerImage(dbPath),null);
});

test('worker accepts the live layer capability with or without the vision flag',async()=>{
 const {localPorts}=await import('./local-ports.mjs');
 const data={capability:'workflow.background-layer-write.v1',createEnabled:true,updateEnabled:true};
 for(const status of [data,{...data,visionEnabled:true}]){
  const ports=localPorts({transport:async()=>status});
  assert.equal(await ports.capability(undefined,'background.layer.image'),true);
 }
 const bad=localPorts({transport:async()=>({...data,visionEnabled:'true'})});
 assert.equal(await bad.capability(undefined,'background.layer.image'),false);
});

test('split holds reference mood, vision only changes atmosphere, and both path slots exclude floating content',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));

 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
def design(category,title):
 md='# '+title+'\n\nPinned design.'
 return {'categoryId':category,'markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
normal=design('category.add.f32e8c81a6de299eb8dca2007545cdfc','배경(레이어) 디자인 설계')
vision=design('category.add.2cf78db06e4c4db6b3dfab058936fd7d','영안 배경 레이어 디자인 설계')
base={'title':'산문','prompt':'검은 안개','role':'middle','originalSha256':'a'*64,'reference':{'sha256':'a'*64}}
for slot,role in [('middle-path','middle'),('near-path','near')]:
 a=prompt({**base,'role':role,'splitRole':slot,'design':normal})
 assert 'authoritative reference' in a and 'only extend the portions that were hidden' in a
 assert 'not permission to change the atmosphere' in a
 b=prompt({**base,'role':role,'visionRole':slot,'design':vision})
 assert 'Lock the camera' in b and 'change only the depicted pigment' in b and vision['markdown'] in b
 for result in (a,b):
  assert 'physically attached to its surface' in result and 'floating or detached objects' in result
  assert 'smoke, fog, mist' in result and 'even if the notes request them' in result
c=prompt({**base,'splitRole':'middle-props','design':normal})
assert 'physically attached to its surface' not in c
`,native],{stdio:'pipe'});
});

test('new original renders with the current published master art data',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n\n## 원본 이미지와 카메라 구도\n- Attach B09 or skip as provided.\n- 조선풍 2D 채색. Thin variable ink. Three broad matte values.\n\n## 투명도·캔버스·좌표 보존\n- Publish separate transparent layers.'
data={'title':'산문','prompt':'새 구도','role':'original','originalSha256':None,'adaptiveOriginal':True,
      'design':{'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,
      'sha256':hashlib.sha256(md.encode()).hexdigest()}}
a=prompt(data)
assert 'Thin variable ink. Three broad matte values.' in a and 'style only' in a and 'one complete new opaque QHD' in a
assert 'Attach B09' not in a and 'Publish separate transparent layers' not in a
assert 'later stages' in a and 'Korean ink-line and muted wash' not in a
`,native],{stdio:'pipe'});
});

test('shared far source assigns different depth bands and excludes middle props',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n\n같은 구도를 유지한다.'
design={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
pin='a'*64
base={'title':'산문','prompt':'가림을 구분한다.', 'design':design,'role':'middle','originalSha256':pin,'reference':{'sha256':pin},'sharedFar':True}
far=prompt({**base,'splitRole':'distant-scenery'})
near=prompt({**base,'splitRole':'near-backdrop'})
for result in (far,near):
 assert 'same preserved original far plate directly' in result and 'never stacked' in result
 assert 'gates, houses' in result and 'far interior silhouettes belonging to this depth' in result
assert 'only the deepest landforms' in far and 'only the closer band' in near and 'borrowing the middle plate' in near
assert 'shallow upper-background band' in far and 'overlap margin' in far and 'transparent lower canvas' in far
sky=prompt({**base,'splitRole':'sky','role':'far'})
for phrase in ('broad upper band','not reduce the sky to a narrow strip','opaque full-canvas skybox','low-detail tonal gradient'):
 assert phrase in sky
try:prompt({**base,'splitRole':'middle-path'})
except ValueError:pass
else:raise AssertionError('shared-far boundary accepted a different stage')
`,native],{stdio:'pipe'});
});

test('near layers forbid all sky and use scene depth plus ground-contact footprints as the boundary',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
fn=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n\n근경 설명.'
d={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
pin='a'*64
p={'title':'산문','prompt':'달이 있다','design':d,'role':'near','originalSha256':pin,'reference':{'sha256':pin}}
for id in (None,'near-path','near-props'):
 text=fn({**p,**({'splitRole':id} if id else {})})
 assert 'Exclude the moon, sun, stars, clouds' in text and 'even if visible in the reference' in text
 assert 'scene depth, not by image row' in text and 'ground-contact footprints' in text
path=fn({**p,'splitRole':'near-path'})
props=fn({**p,'splitRole':'near-props'})
assert 'Remove the side trees, bamboo, shrubs, upright rocks' in path
assert 'Fill the former footprint' in path
assert 'zero alpha between objects' in props and 'entire path or walkable surface' in props
mid=fn({**p,'role':'middle','splitRole':'middle-props','prompt':'Keep the forest and all of the road.'})
assert 'ground in the immediate contact area' in mid
assert 'genuine transparent PNG alpha' in mid and 'return zero alpha' not in mid
assert mid.index('Do not reproduce the full walkable zone') < mid.index('Keep the forest and all of the road.')
for brief in ('부두의 부표와 밧줄', '동굴 안의 버섯과 수정'):
 for slot in ('middle-background','middle-props','middle-path'):
  out=fn({**p,'title':'새로운 장소','role':'middle','splitRole':slot,'prompt':brief})
  assert brief in out and 'gate' not in out.lower() and 'wall' not in out.lower()
  if slot=='middle-props':
   assert 'no particular object type is required' in out
   assert 'Omitting content assigned to other plates is intentional' in out
`,native],{stdio:'pipe'});
});

test('fresh depth stages pin ordered exclusion plates and only an empty near uses authored fallback',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import base64, hashlib, json, runpy, struct, sys, tempfile, zlib
from pathlib import Path
m=runpy.run_path(sys.argv[1]); prompt=m['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n\n산문.'
def digest(x):return hashlib.sha256(json.dumps(x,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
def png(seed):
 def c(tag,p):return struct.pack('>I',len(p))+tag+p+struct.pack('>I',zlib.crc32(tag+p))
 return bytes.fromhex('89504e470d0a1a0a')+c(b'IHDR',struct.pack('>2I5B',2560,1440,8,2,0,0,0))+c(b'IDAT',zlib.compress((b'\0'+bytes([seed,0,0])*2560)*1440))+c(b'IEND',b'')
def ref(seed):
 raw=png(seed); key=hashlib.sha256(raw).hexdigest()
 return {'sha256':key,'assetId':key+'.png','base64':base64.b64encode(raw).decode()}
class Pairs:
 durable=staticmethod(Path.write_bytes)
 digest=staticmethod(digest)
r0,r1,r2=map(ref,range(3))
base={'title':'산문','prompt':'원래 분위기 유지','design':{'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()},'originalSha256':r0['sha256'],'reference':r0}
mid={**base,'depthStage':True,'role':'middle','excludedReferences':[r1]}
near={**base,'depthStage':True,'role':'near','excludedReferences':[r1,r2]}
assert 'Attachment 2 is the already assigned far depth' in prompt(mid)
assert 'draw new low grounded props' not in prompt(mid)
assert 'If there are no original near elements left, draw new low grounded props' in prompt(near)
assert 'Exclude the moon, sun, stars, clouds' in prompt(near)
def reject(fn):
 try:fn()
 except ValueError:return
 raise AssertionError('invalid references accepted')
reject(lambda:prompt({**near,'excludedReferences':[r1]}))
reject(lambda:prompt({**near,'excludedReferences':[r1,r0]}))
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp).resolve()
 bound=m['prepare_depth_references'](near,Pairs(),root)
 assert [r['sha256'] for r in bound['references']]==[r0['sha256'],r1['sha256'],r2['sha256']]
 args={'prompt':prompt(near),'transparent_background':True,'referenced_image_paths':[r['localPath'] for r in bound['references']]}
 p={'providerId':'codex.image_gen','toolName':'image_gen.imagegen','arguments':args,'metadata':{'referenceManifest':bound}}
 claim={'providerRequest':p,'providerRequestHash':digest(p),'referenceManifest':bound,'index':0}
 check=lambda: m['checked_background_reference'](claim,[root/'references'],digest,transparent=True,reference_ids=m['_DEPTH_REFERENCE_IDS']['near'])
 assert check()==p
 Path(args['referenced_image_paths'][2]).write_bytes(png(5))
 reject(check)
for role, split, resolution in [('far','sky','2560 × 960'),('middle','distant-scenery','2560 × 960'),('middle','near-backdrop','2560 × 960')]:
 result=prompt({**base,'role':role,'splitRole':split,'sharedFar':True,'farPanorama':True})
 assert resolution in result and '(8:3)' in result and 'The generated PNG is kept as-is' in result
`,native],{stdio:'pipe'});
});

test('staged source ownership uses the bottom fifth, fills missing content and matches each depth reference',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
m=runpy.run_path(sys.argv[1]); fn=m['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n\nThin ink.'
d={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
def ref(k):return {'sha256':k*64,'assetId':k*64+'.png','base64':'AA=='}
base={'title':'새 장소','prompt':'새 여백','design':d,'role':'far','originalSha256':'a'*64,'reference':ref('a'),'depthStage':True,'stagedDepth':True}
a=fn(base)
assert 'existing mountains and sky' in a and 'existing distant wall and ceiling' in a and 'painted checkerboard' in a
near={**base,'role':'near','excludedReferences':[ref('b')]}
assert 'bottom 20 percent' in fn(near) and 'If no road is present' in fn(near)
assert 'not a crop line' in fn(near) and 'opaque pixels are not an exclusion mask' in fn(near)
assert m['_DEPTH_REFERENCE_IDS'][m['depth_reference_mode'](near)]==('background-scene','excluded-far')
middle={**base,'role':'middle','excludedReferences':[ref('b'),ref('c')]}
assert 'wider connected path' in fn(middle) and 'beneath their footprints' in fn(middle)
for staged in (base, near, middle):
 mood=fn(staged)
 assert mood.startswith('첨부한 원본 이미지를 편집해 주세요.')
 assert 'This is separation, not a restyle' in mood
 assert 'palette, saturation, brightness, shadow depth' in mood
 assert 'Do not brighten, saturate, sharpen, or increase contrast' in mood
 assert 'matching adjacent source colors and lighting' in mood
 assert 'source atmosphere wins' in mood
assert m['_DEPTH_REFERENCE_IDS'][m['depth_reference_mode'](middle)]==('background-scene','excluded-far','excluded-near')
for p in ({**near,'excludedReferences':[]},{**middle,'excludedReferences':[ref('c')]}):
 try: fn(p)
 except ValueError: pass
 else: raise AssertionError('wrong exclusion set accepted')
split={k:v for k,v in base.items() if k not in ('stagedDepth','depthStage')}
def layer(id,role):return fn({**split,'role':role,'splitRole':id,'stagedSplit':True})
assert 'paint the non-sky landforms' in layer('distant-scenery','middle')
assert 'Leave sky and everything outside the terrain genuinely transparent' in layer('distant-scenery','middle')
assert 'Fill the full canvas with opaque sky' not in layer('distant-scenery','middle')
assert layer('distant-scenery','middle').startswith('첨부한 원본 이미지를 편집해 주세요.')
for band in ['middle','near']:
 ground=layer(band+'-path',band)
 props=layer(band+'-props',band)
 assert 'playable surface' in ground
 assert ('원본에서 건축물만 분리해 주세요.' if band=='middle' else 'solid objects and decorative scenery') in props
 for prompt in (ground,props):
  assert prompt.startswith('첨부한 원본 이미지를 편집해 주세요.')
  assert '화면상 위치와 크기' in prompt and 'bottom fifth' not in prompt
 for prompt in ((ground,props) if band=='near' else (ground,)):
  assert 'flexible separation guidance' in prompt and 'only the parts relevant' in prompt
  assert 'prefer a coherent complementary plate' in prompt and 'natural edges overlap' in prompt
variation=fn({**split,'regenerateDepth':True,'prompt':'불타는 대나무 숲, 영안'})
assert 'not a replacement' in variation and 'world state' in variation and '불타는 대나무 숲, 영안' in variation
`,native],{stdio:'pipe'});
});

test('current PDS background readiness enables the worker with all published capabilities',async()=>{
 const {localPorts}=await import('./local-ports.mjs');
 const v={capability:'workflow.background-layer-write.v1',createEnabled:true,updateEnabled:true,
  visionEnabled:true,regenerateEnabled:true,detailSplitEnabled:true};
 const available=data=>localPorts({transport:async()=>data}).capability(undefined,'background.layer.image');
 assert.equal(await available(v),true);
 assert.equal(await available({...v,replaceEnabled:true}),true);
 assert.equal(await available({...v,replaceEnabled:1}),false);
 assert.equal(await available({...v,detailSplitEnabled:1}),false);
 assert.equal(await available({...v,alien:true}),false);
 assert.equal(await available({...v,createEnabled:false,updateEnabled:false}),false);
});

test('conflict diagnosis projects only ImageGen art argument and safe settings, never the local reference',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import runpy,sys
detail=runpy.run_path(sys.argv[1])['layer_conflict_detail']
args={'prompt':'붓결을 보존한다.\nDraw just the path/ground.', 'transparent_background':True,
      'referenced_image_paths':['/private/reference.png'], 'cli':'never display'}
data={'role':'middle','splitRole':'middle-path','reference':{'base64':'unavailable'}}
assert detail(data,args)=={'plate':'middle-path','prompt':args['prompt'],'transparent':True,'referenceCount':1}
for line in ('/tmp','/Users/something/image.png','~/.secret','data:image/png;base64,eA',
             'token: secret-value','sk-proj-0987654321','a'*64,r'C:\\Users\\image.png','folder/img.png'):
    assert detail(data,{**args,'prompt':line})['prompt'] is None,line
`,native],{stdio:'pipe'});
});

test('the real native layer entry returns the configured art prompt for a verified CLI source-conflict turn',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,json,runpy,sys,threading
from types import SimpleNamespace
m=runpy.run_path(sys.argv[1])
run=m['run']
observed={}
def factory(root,_):
    def fail(claim):
        args=claim['providerRequest']['arguments']
        observed['args']=args
        private_folder=root/'native-cli'/'node.image.test'
        private_folder.mkdir(parents=True)
        (private_folder/'response.json').write_text(json.dumps({
            'state':'blocked','error':'NODE_IMAGE_REQUEST_SOURCE_CONFLICT',
            'privateReceipt':'THIS_IS_NOT_ART_PROMPT'}))
        raise ValueError('NODE_IMAGE_REQUEST_SOURCE_CONFLICT')
    return SimpleNamespace(generate=fail), SimpleNamespace(settled=True)
def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True).encode()).hexdigest()
run.__globals__['bind']=lambda *_:(factory,factory,factory,None,{},digest,None)
md='# 배경(레이어) 디자인 설계\n원본의 명암을 유지한다.'
data={'title':'폐가','prompt':'고정 카메라 원본','design':{
      'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc','markdown':md,
      'sha256':hashlib.sha256(md.encode()).hexdigest()},
      'role':'original','originalSha256':None}
result=run(SimpleNamespace(stopped=threading.Event()),{'mode':'render-background-layer','data':data},None,None)
assert result=={'code':25,'blockReason':'source_conflict','blockPrompt':{
    'prompt':observed['args']['prompt'],'plate':'original','transparent':False,'referenceCount':0}},result
`,native],{stdio:'pipe'});
});

test('detailed far pair splits the pinned reference into opaque sky and all non-sky, preserving source colors',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
m=runpy.run_path(sys.argv[1])
md='# 배경(레이어) 디자인 설계\n원본.'
base={'title':'폐가','prompt':'분위기 유지','design':{
    'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc',
    'markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()
},'originalSha256':'a'*64,'reference':{'sha256':'a'*64},'stagedSplit':True}
for id,role,detail,transparent in (
    ('sky','far','remove every mountain, ridge silhouette',False),
    ('distant-scenery','middle','paint the non-sky landforms',True),
):
    payload={**base,'splitRole':id,'role':role}
    prompt=m['background_layer_prompt'](payload)
    assert prompt.startswith('첨부한 원본 이미지를 편집해 주세요.')
    assert detail in prompt and 'exact palette, saturation, exposure' in prompt
    assert m['background_layer_transparent'](payload) == transparent
    if id == 'sky':
        assert 'Replace the entire area formerly covered by land with continuous reconstructed sky' in prompt
        assert 'Fill the full canvas with opaque sky' in prompt
        assert 'Preserve only the existing sky, moon and clouds' in prompt
        assert 'never to override the source-based branch' in prompt and 'no visible land silhouettes' in prompt
        assert 'successful opaque backing even when no sky exists' in prompt and 'walls, ceiling and ambient shadow' in prompt
        assert 'Do not invent an exterior, sky, moon, ridges or a new opening' in prompt
        assert 'Keep the visible content in its original coordinates' not in prompt
    else:
        assert 'Leave sky and everything outside the terrain genuinely transparent' in prompt
        assert 'distinct far interior silhouettes' in prompt
        assert 'Fill the full canvas with opaque sky' not in prompt
`,native],{stdio:'pipe'});
});
