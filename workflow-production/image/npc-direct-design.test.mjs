import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {crc32,deflateSync} from 'node:zlib';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {createNpcDesignCutout,npcDesignAlphaPorts} from '../postprocess/npc-design-alpha.mjs';
import {imageTick,parseImageArgs} from './image-runner.mjs';
import {localPorts,npcDirectDesignPath} from './local-ports.mjs';
import {npcDirectPngAlpha} from './npc-direct-image.mjs';
import {recoverNpcDesignPublications,npcDirectDesignKey,npcDirectDesignOperation,npcDirectDesignSchema,nextNpcDirectDesignFromPath,validNpcDirectDesignInput,npcDesignAlphaOperation,npcDesignAlphaKey,npcRawRef,nextNpcDesignAlphaFromPath,runNpcDesignAlphaFromPath} from './npc-direct-design-worker.mjs';

const u32=n=>{const out=Buffer.alloc(4);out.writeUInt32BE(n);return out;};
const chunk=(type,data)=>{
 const payload=Buffer.concat([Buffer.from(type),data]);
 return Buffer.concat([u32(data.length),payload,u32(crc32(payload))]);
};
function fixturePng(color=2,subject=true,backgroundAlpha=0){
 const side=96,channels=color===6?4:3,data=Buffer.alloc((channels*side+1)*side);
 for(let y=0;y<side;y++)for(let x=0;x<side;x++){
  const i=y*(channels*side+1)+x*channels+1;
  const foreground=subject&&x>=24&&x<72&&y>=16&&y<80;
  if(foreground){data[i]=170;data[i+1]=40;data[i+2]=80;if(channels===4)data[i+3]=255;}
  else {data[i+1]=255;if(channels===4)data[i+3]=backgroundAlpha;}
 }
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([u32(side),u32(side),Buffer.from([8,color,0,0,0])])),
  chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0))]);
}
const original=fixturePng(),transparent=fixturePng(6),reference=fixturePng(6,false);
test('checks the registry readiness path rather than the publish route',async()=>{
 const pds=localPorts({transport:async req=>{
  assert.equal(req.path,npcDirectDesignPath+'/readiness');
  assert.equal(req.method,'GET');
  return {enabled:true,schemaVersion:'workflow.npc-design-write'};
 }});
 assert.equal(await pds.capability(undefined,npcDirectDesignOperation),true);
});
test('NPC provider runs CorridorKey only, then checks the output geometry',async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ngs-npc-corridor-test-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const configPath=join(root,'config.json'),corridorConfigPath=join(root,'corridor.json');
 const python=join(root,'runner'),cli=join(root,'corridorkey'),models=join(root,'models');
 mkdirSync(join(models,'1024x1536-t1'),{recursive:true});
 const fixture=join(root,'native.png');
 writeFileSync(fixture,transparent);
 writeFileSync(configPath,JSON.stringify({FRAME_ALPHA_PYTHON:python}));
 writeFileSync(corridorConfigPath,JSON.stringify({PROP_CORRIDOR_V2_CLI:cli,PROP_CORRIDOR_V2_MODEL_ROOT:models}));
 writeFileSync(python,[
  '#!/bin/sh','test "$HF_HUB_OFFLINE:$TRANSFORMERS_OFFLINE" = 1:1 || exit 1',
  'case "$2" in */npc-design-corridor.py) ;; *) exit 1;; esac',
  'case "$3" in prepare) test -f "$4/input.png" ;; finish) test -f "$4/ran" && /bin/cp '+fixture+' "$4/output.png" ;; *) exit 1 ;; esac'
 ].join('\n')+'\n',{mode:0o700});
 writeFileSync(cli,[
  '#!/bin/sh','test "$HF_HUB_OFFLINE" = 1 && test "$3" = --output-dir || exit 1',
  'case " $* " in *" --precision fp32 "*" --screen green "*" --outputs cutout "*) ;; *) exit 1 ;; esac',
  '/usr/bin/touch "$(/usr/bin/dirname "$4")/ran"'
 ].join('\n')+'\n',{mode:0o700});
 const cutout=await createNpcDesignCutout({configPath,corridorConfigPath});
 const before=Buffer.from(original);assert.deepEqual(await cutout(original),transparent);assert.deepEqual(original,before);
 writeFileSync(fixture,original);
 await assert.rejects(cutout(original),/NPC_DESIGN_CUTOUT_GEOMETRY/);
});

const id='request.official.'+'1'.repeat(64),taskId='workflow.task.'+sha(canonical([id,npcDirectDesignKey]));
const alphaTaskId='workflow.task.'+sha(canonical([id,npcDesignAlphaKey]));
const owner='npc.design-'+id.slice(17),sourceId='cutout-'+'2'.repeat(64),master={document:{projectId:'ProjectBS',hierarchy:{archivedCategoryIds:[]},
 sections:[{id:'category.add.4ba227a1a35a4d94b410143177e45571',fields:[{id:'content',value:[
 '# NPC 이미지 공통 화풍','## 캐릭터 고유 설정과 공통 화풍의 역할','A single ink character',
 '## 먹선·색면·명암과 재질','Thin lines','## 일관성 검수와 금지 표현','No border'].join('\n')}]}]}};
function dbFixture(t,input){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ngs-npc-direct-test-'))),dbPath=join(root,'workflow.sqlite');
 writeFileSync(dbPath,'',{mode:0o600});
 const db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id PRIMARY KEY,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,reason);
 CREATE TABLE workflow_tasks(task_id PRIMARY KEY,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count,portrait_read_owner_pid);`);
 const p=canonical({schemaVersion:npcDirectDesignSchema,projectId:'binari',...input});
 db.prepare('INSERT INTO workflow_runs VALUES (?,?,?,?,?,?,1,?,NULL)').run(id,'binari',npcDirectDesignOperation,npcDirectDesignSchema,p,sha(p),'planned');
 db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?,?,?,NULL,1,NULL,?,0,NULL)').run(taskId,id,npcDirectDesignKey,npcDirectDesignOperation,'image',canonical(input),'pending');
 if(!['portrait','representative'].includes(input.kind))db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?,?,?,NULL,1,?,?,0,NULL)').run(
  alphaTaskId,id,npcDesignAlphaKey,npcDesignAlphaOperation,'postprocess',canonical(input),taskId,'pending');
 return {dbPath,db};
}
const rawPayload={sha256:sha(original),base64:original.toString('base64')};
for(const kind of ['original','variant'])
test('NPC '+kind+' renders raw only, then alpha publishes the exact final result',async t=>{
 const input={kind,intent:'등을 보인 서진',...(kind!=='original'?{npcId:owner,source:{id:sourceId,sha256:sha(reference)}}:{})};
 const f=dbFixture(t,input),npcRoot='binari/npcs/'+owner+'/',resultRef=kind==='portrait'?
  npcRoot+'assets/portraits/design-'+id.slice(17,57)+'/image.png':npcRoot+'design/metadata.json';
 assert.deepEqual({...nextNpcDirectDesignFromPath(f.dbPath)},{taskId,officialRequestId:id});
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
 const settings=parseImageArgs(['--execute','--db',f.dbPath,'--official-request-id',id,'--task-id',taskId,'--operation',npcDirectDesignOperation]);
 const order=[],sourceRaw=transparent;
 const stagePayload={sha256:sha(sourceRaw),base64:sourceRaw.toString('base64')};
 const pds={readNpcDirectDesign:async c=>{
  order.push('read');assert.equal(c.officialRequestId,id);
  return {kind,intent:input.intent,npcId:owner,source:input.source?{...input.source,base64:reference.toString('base64')}:null};
 },resultNpcDirectDesign:async()=>({state:'absent'}),readCinematicConcept:async()=>{order.push('master');return master;},publishNpcDirectDesign:async(c,a)=>{
  order.push('publish-raw');assert.deepEqual(a,{image:stagePayload});
  return {ok:true,resultRef:npcRawRef(id)};
 },reconcileNpcDirectDesign:async()=>assert.fail('exact completed ledger row avoids unnecessary reconcile')};
 const result=await imageTick({...settings,pds,renderNpcDirectDesign:async data=>{
  order.push('render');assert.equal(data.intent,input.intent);assert.match(data.masterMarkdown,/A single ink character/);
  if(kind==='original')assert.equal(data.source,undefined);else assert.deepEqual(data.source,reference);
  return sourceRaw;
 }},{check:async()=>({ready:true})});
 assert.deepEqual(result,{state:'completed',taskId,resultRef:npcRawRef(id)});
 assert.deepEqual(order,['read','master','render','publish-raw']);
 assert.deepEqual({...nextNpcDesignAlphaFromPath(f.dbPath)},{taskId:alphaTaskId,officialRequestId:id});
 const cleaned=await runNpcDesignAlphaFromPath({dbPath:f.dbPath,officialRequestId:id,taskId:alphaTaskId,frameOriginal:async raw=>{order.push('frame');assert.equal(kind,'original');return raw;},cutout:async raw=>{
  assert.equal(kind,'portrait');order.push('alpha');assert.deepEqual(raw,original);return transparent;
 },pds:{read:async()=>stagePayload,publish:async(claim,a)=>{
  order.push('publish-alpha');assert.equal(claim.taskId,alphaTaskId);
  assert.deepEqual(a,{image:{sha256:sha(transparent),base64:transparent.toString('base64')}});
  return {ok:true,resultRef};
 },reconcile:async()=>assert.fail()}});
 assert.deepEqual(cleaned,{state:'completed',taskId:alphaTaskId,resultRef});
 assert.deepEqual(order,['read','master','render','publish-raw',...(kind==='portrait'?['alpha']:kind==='original'?['frame']:[]),'publish-alpha']);
});
for (const output of [original,transparent])
test('portrait uses one stage, publishes native PNG bytes and reconciles lost acknowledgement',async t=>{
 const input={kind:'portrait',intent:'낮은 시선',name:'연주 · 걱정',npcId:owner,source:{id:sourceId,sha256:sha(reference)}};
 const f=dbFixture(t,input),resultRef='binari/npcs/'+owner+'/assets/portraits/design-'+id.slice(17,57)+'/image.png';
 assert.deepEqual({...nextNpcDirectDesignFromPath(f.dbPath)},{taskId,officialRequestId:id});
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
 let renders=0,reconciles=0;
 const r=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,
  renderNpcDirectDesign:async data=>{renders++;assert.deepEqual(data.source,reference);
   assert.equal(data.intent,'낮은 시선');assert.equal(Object.hasOwn(data,'name'),false);return output; },
  pds:{readNpcDirectDesign:async()=>({...input,source:{...input.source,base64:reference.toString('base64')}}),
   resultNpcDirectDesign:async()=>({state:'absent'}),readCinematicConcept:async()=>master,
   publishNpcDirectDesign:async(_claim,{image})=>{assert.deepEqual(Buffer.from(image.base64,'base64'),output);throw Error('lost reply');},
   reconcileNpcDirectDesign:async()=>{reconciles++;return {state:'published',resultRef};}}},{check:async()=>({ready:true})});
 assert.deepEqual(r,{state:'completed',taskId,resultRef});assert.equal(renders,1);assert.equal(reconciles,1);
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
});
test('explicit representative copies a named opaque portrait without art, model or matting',async t=>{
 const name='named-portrait/design-'+'c'.repeat(40),source={id:name,sha256:sha(original)};
 const input={kind:'representative',intent:'대표 지정',npcId:owner,source};
 const f=dbFixture(t,input),data={sha256:source.sha256,base64:original.toString('base64')};
 const resultRef='binari/npcs/'+owner+'/assets/portraits/representative/portrait.png';
 const raw=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,
  renderNpcDirectDesign:async()=>assert.fail('selection must not generate'),
  pds:{readNpcDirectDesign:async()=>({...input,source:{...source,base64:data.base64}}),
   resultNpcDirectDesign:async()=>({state:'absent'}),readCinematicConcept:async()=>assert.fail('selection needs no art'),
   publishNpcDirectDesign:async(_claim,{image})=>{assert.deepEqual(image,data);return {ok:true,resultRef};},
   reconcileNpcDirectDesign:async()=>assert.fail()}},{check:async()=>({ready:true})});
 assert.deepEqual(raw,{state:'completed',taskId,resultRef});
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
});
for(const kind of ['original','variant'])
test('an opaque '+kind+' is rejected before raw save and never calls removal',async t=>{
 const input={kind,intent:'native alpha required',...(kind==='variant'?{npcId:owner,source:{id:sourceId,sha256:sha(reference)}}:{})};
 const expected='NPC_DESIGN_'+kind.toUpperCase()+'_REQUIRES_ALPHA';
 const f=dbFixture(t,input);
 const result=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,
  renderNpcDirectDesign:async()=>fixturePng(6,true,255),
  pds:{readNpcDirectDesign:async()=>({...input,npcId:owner,source:input.source?{...input.source,base64:reference.toString('base64')}:null}),
   resultNpcDirectDesign:async()=>({state:'absent'}),readCinematicConcept:async()=>master,
   publishNpcDirectDesign:async()=>assert.fail(),reconcileNpcDirectDesign:async()=>assert.fail()}},
  {check:async()=>({ready:true})});
 assert.equal(result.code,expected);
 f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(npcRawRef(id),taskId);
 const legacy=await runNpcDesignAlphaFromPath({...f,officialRequestId:id,taskId:alphaTaskId,cutout:async()=>assert.fail(),
  pds:{read:async()=>rawPayload,publish:async()=>assert.fail(),reconcile:async()=>assert.fail()}});
 assert.equal(legacy.code,expected);
});
test('actual transparent PNG is published byte-for-byte without any background removal',async t=>{
 for(const kind of ['original','variant']){
  const input={kind,intent:'native alpha',...(kind==='original'?{}:{npcId:owner,source:{id:sourceId,sha256:sha(reference)}})};
  const f=dbFixture(t,input);
  f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(npcRawRef(id),taskId);
  const resultRef='binari/npcs/'+owner+(kind==='portrait'?'/assets/portraits/design-'+id.slice(17,57)+'/image.png':'/design/metadata.json');
  let saves=0;
  const job=await runNpcDesignAlphaFromPath({dbPath:f.dbPath,officialRequestId:id,taskId:alphaTaskId,
   cutout:async()=>assert.fail('already transparent'),frameOriginal:async raw=>{assert.equal(kind,'original');return raw;},
   pds:{read:async()=>({sha256:sha(transparent),base64:transparent.toString('base64')}),
    publish:async(_claim,{image})=>{saves++;assert.equal(image.sha256,sha(transparent));assert.deepEqual(Buffer.from(image.base64,'base64'),transparent);return {ok:true,resultRef};},
    reconcile:async()=>({state:'published',resultRef})}});
  assert.equal(saves,1);
  assert.equal(job.state,'completed');
 }
});
test('opaque RGBA is not a cutout and all-clear RGBA never enters removal',async t=>{
 const opaque=fixturePng(6,true,255);
 assert.equal(npcDirectPngAlpha(opaque),'opaque');assert.equal(npcDirectPngAlpha(reference),'empty');
 assert.equal(npcDirectPngAlpha(original),'opaque');assert.equal(npcDirectPngAlpha(transparent),'transparent');
 const f=dbFixture(t,{kind:'original',intent:'empty'});
 f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(npcRawRef(id),taskId);
 const job=await runNpcDesignAlphaFromPath({dbPath:f.dbPath,officialRequestId:id,taskId:alphaTaskId,
  cutout:async()=>assert.fail(),pds:{read:async()=>({sha256:sha(reference),base64:reference.toString('base64')}),
   publish:async()=>assert.fail(),reconcile:async()=>assert.fail()}});
 assert.equal(job.code,'NPC_DESIGN_ALPHA_EMPTY');
});
test('an old two-stage portrait is not automatically claimed again',t=>{
 const input={kind:'portrait',intent:'이전 작업',npcId:owner,source:{id:sourceId,sha256:sha(reference)}};
 const f=dbFixture(t,input);
 f.db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?,?,?,NULL,1,?,?,0,NULL)').run(
  alphaTaskId,id,npcDesignAlphaKey,npcDesignAlphaOperation,'postprocess',canonical(input),taskId,'pending');
 assert.equal(nextNpcDirectDesignFromPath(f.dbPath),null);
 f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(npcRawRef(id),taskId);
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
});
test('alpha rejects changed source bytes or wrong predecessor before cutout',async t=>{
 const f=dbFixture(t,{kind:'original',intent:'원본 일치'});
 f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run('wrong-private-ref',taskId);
 assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
 const attempt={dbPath:f.dbPath,officialRequestId:id,taskId:alphaTaskId,cutout:async()=>assert.fail(),
  pds:{read:async()=>({...rawPayload,sha256:'0'.repeat(64)}),publish:async()=>assert.fail(),reconcile:async()=>assert.fail()}};
 await assert.rejects(runNpcDesignAlphaFromPath(attempt),/ALPHA_PREDECESSOR_CHANGED/);
 f.db.prepare('UPDATE workflow_tasks SET result_ref=? WHERE task_id=?').run(npcRawRef(id),taskId);
 assert.equal((await runNpcDesignAlphaFromPath(attempt)).code,'NPC_DESIGN_ALPHA_SOURCE_MISMATCH');
});
test('raw retry recovers already-saved immutable receipt before model or source access',async t=>{
 const f=dbFixture(t,{kind:'original',intent:'해시 복구'});
 const r=await imageTick({...f,mode:'execute',officialRequestId:id,taskId,operation:npcDirectDesignOperation,renderNpcDirectDesign:async()=>assert.fail(),
  pds:{resultNpcDirectDesign:async()=>({state:'published',resultRef:npcRawRef(id)}),readNpcDirectDesign:async()=>assert.fail(),
   readCinematicConcept:async()=>assert.fail(),publishNpcDirectDesign:async()=>assert.fail(),reconcileNpcDirectDesign:async()=>assert.fail()}},
  {check:async()=>({ready:true})});
 assert.deepEqual(r,{state:'completed',taskId,resultRef:npcRawRef(id)});
});
test('legacy single-stage image graph is never selected',t=>{
 const f=dbFixture(t,{kind:'original',intent:'레거시'});
 f.db.prepare('DELETE FROM workflow_tasks WHERE task_id=?').run(alphaTaskId);
 assert.equal(nextNpcDirectDesignFromPath(f.dbPath),null);assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
});
test('alpha port is limited to readiness, exact predecessor read, save and reconcile',async()=>{
 const calls=[],claim={taskId:alphaTaskId},artifact={image:rawPayload};
 const p=npcDesignAlphaPorts({transport:async(path,req)=>{
  calls.push([path,req.body]);
  return Buffer.from(JSON.stringify(path.endsWith('/readiness')?{enabled:true,schemaVersion:'workflow.npc-design-remove-background'}:rawPayload));
 }});
 assert.equal(await p.ready(),true);assert.deepEqual(await p.read(claim),rawPayload);
 await p.publish(claim,artifact);await p.reconcile(claim);
 assert.deepEqual(calls.map(([path])=>path),['/readiness','/read','','/reconcile'].map(x=>npcDirectDesignPath+'/alpha'+x));
 assert.deepEqual(calls.map(([,body])=>body),[undefined,{claim},{claim,artifact},{claim}]);
});
test('variant generation accepts only cutout and variant asset slots',()=>{
 const input={kind:'variant',intent:'옆모습',npcId:owner,source:{id:sourceId,sha256:sha(reference)}};
 assert.equal(validNpcDirectDesignInput(input),true);
 assert.equal(validNpcDirectDesignInput({...input,source:{...input.source,id:'variant-'+'3'.repeat(64)}}),true);
 assert.equal(validNpcDirectDesignInput({...input,source:{...input.source,id:'original'}}),false);
});
test('refuses edited reference bytes before constructing a model request',async t=>{
 const input={kind:'portrait',intent:'옆모습',npcId:owner,source:{id:sourceId,sha256:sha(reference)}},f=dbFixture(t,input);
 const pds={readNpcDirectDesign:async()=>({...input,source:{...input.source,base64:original.toString('base64')}}),readCinematicConcept:async()=>assert.fail(),
  resultNpcDirectDesign:async()=>({state:'absent'}),reconcileNpcDirectDesign:async()=>assert.fail(),publishNpcDirectDesign:async()=>assert.fail()};
 const r=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,pds,renderNpcDirectDesign:async()=>assert.fail()},
  {check:async()=>({ready:true})});
 assert.equal(r.state,'failed');assert.equal(r.code,'NPC_DESIGN_WORKFLOW_SOURCE_MISMATCH');
});

const propImage=fixturePng(6,true,90);
const propReference={propId:'soft-swaddle-variant',revision:2,sha256:'b'.repeat(64),imageSha256:sha(propImage)};
test('optional prop pin is exact and accepted only for NPC variant requests',()=>{
 const input={kind:'variant',intent:'천을 들게 해 주세요.',npcId:owner,source:{id:sourceId,sha256:sha(reference)}};
 assert.equal(validNpcDirectDesignInput(input),true);
 assert.equal(validNpcDirectDesignInput({...input,propReference}),true);
 for(const bad of [null,{...propReference,revision:0},{...propReference,revision:'2'},
  {...propReference,propId:'../props'},{...propReference,imageSha256:'bad'},{...propReference,base64:''}])
  assert.equal(validNpcDirectDesignInput({...input,propReference:bad}),false);
 assert.equal(validNpcDirectDesignInput({kind:'original',intent:input.intent,propReference}),false);
 assert.equal(validNpcDirectDesignInput({...input,kind:'portrait',propReference}),false);
 assert.equal(validNpcDirectDesignInput({...input,kind:'representative',source:{...input.source,id:'named-portrait/design-'+'a'.repeat(40)},propReference}),false);
});

test('paired NPC read port can carry two eight-MiB base64 references',async()=>{
 const pds=localPorts({transport:async req=>{
  assert.equal(req.path,npcDirectDesignPath+'/read');
  assert.ok(req.responseLimit>2*4*Math.ceil(8*1024*1024/3));
 }});
 await pds.readNpcDirectDesign({officialRequestId:id});
});

for(const scenario of ['exact','missing','wrong-id','wrong-revision','wrong-manifest','wrong-image-pin','wrong-image-bytes','not-png'])
test('NPC variant verifies optional prop reference before rendering: '+scenario,async t=>{
 const badImage=Buffer.from('not a PNG');
 const input={kind:'variant',intent:'옷을 바꾸고 천을 들게 해 주세요.',npcId:owner,source:{id:sourceId,sha256:sha(reference)},
  propReference:scenario==='not-png'?{...propReference,imageSha256:sha(badImage)}:propReference};
 const f=dbFixture(t,input),expected=scenario==='exact';
 const bound={...input,source:{...input.source,base64:reference.toString('base64')},propReference:{...input.propReference,base64:propImage.toString('base64')}};
 if(scenario==='missing')delete bound.propReference;
 if(scenario==='wrong-id')bound.propReference.propId='another';
 if(scenario==='wrong-revision')bound.propReference.revision++;
 if(scenario==='wrong-manifest')bound.propReference.sha256='a'.repeat(64);
 if(scenario==='wrong-image-pin')bound.propReference.imageSha256='a'.repeat(64);
 if(scenario==='wrong-image-bytes')bound.propReference.base64=original.toString('base64');
 if(scenario==='not-png')bound.propReference.base64=badImage.toString('base64');
 let renders=0,publishes=0;
 const r=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,pds:{
  resultNpcDirectDesign:async()=>({state:'absent'}),
  readNpcDirectDesign:async()=>bound,readCinematicConcept:async()=>master,
  publishNpcDirectDesign:async()=>{publishes++;return {ok:true,resultRef:npcRawRef(id)};},
  reconcileNpcDirectDesign:async()=>assert.fail()
 },renderNpcDirectDesign:async data=>{
  renders++;assert.deepEqual(data.source,reference);assert.deepEqual(data.propReference,propImage);
  assert.equal(data.intent,input.intent);
  return transparent;
 }},{check:async()=>({ready:true})});
 assert.equal(renders,Number(expected));assert.equal(publishes,Number(expected));
 assert.equal(r.state,expected?'completed':'failed');
 if(!expected)assert.match(r.code,/NPC_DESIGN_WORKFLOW_(?:PROP_REFERENCE|READ)_MISMATCH/);
});

test('trusted Python bridge uses only the dedicated native mode and the exact source bytes',()=>{
 const path=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const py=String.raw`
import base64,hashlib,json,sys,runpy
from pathlib import Path
from types import SimpleNamespace
mod=runpy.run_path(sys.argv[1]); run=mod["run"]
def digest(x): return hashlib.sha256(json.dumps(x,sort_keys=True).encode()).hexdigest()
def blocked(*_): raise AssertionError("unexpected existing renderer or planner")
wire=json.load(sys.stdin);raw=base64.b64decode(wire["raw"]);source=base64.b64decode(wire["source"]);prop=base64.b64decode(wire["prop"])
prompts={}
class Fake:
 def generate(self,claim):
  args=claim["providerRequest"]["arguments"]
  assert args["transparent_background"] is True and "real transparent alpha" in args["prompt"]
  if kind in ("original","variant"):
   assert "must have real alpha itself" in args["prompt"]
   assert "pure-green background" not in args["prompt"]
  else:
   assert "no later masking or background removal" in args["prompt"]
  assert "Published master art" in args["prompt"] and "Exact character brief" in args["prompt"]
  paths=args.get("referenced_image_paths",[])
  assert len(paths)==(kind!="original")+with_prop
  if paths:
   assert Path(paths[0]).read_bytes()==source
  if with_prop:
   assert Path(paths[1]).read_bytes()==prop
   manifest=claim["referenceManifest"]
   assert manifest==claim["providerRequest"]["metadata"]["referenceManifest"]
   assert manifest["manifestHash"]==digest({"references":manifest["references"]})
   assert args["prompt"]==prompts[kind], "optional image must not inject additional prompt text"
  else:
   prompts[kind]=args["prompt"]
  if kind=="variant":
   assert "based only" not in args["prompt"]
   assert "where the brief does not request a change" in args["prompt"]
   assert args["prompt"].endswith("author direction")
  return raw,{**claim,"sha256":hashlib.sha256(raw).hexdigest(),"actualToolOutput":True}
class Pairs:
 @staticmethod
 def reference(raw,identity,folder,source):
  folder.mkdir(exist_ok=True);p=folder/source["assetId"];p.write_bytes(raw)
  return {"references":[{"localPath":str(p)}]}
blocked.npc_direct_design=lambda *_:(Fake(),SimpleNamespace(settled=True))
run.__globals__["bind"]=lambda *_:(blocked,blocked,blocked,Pairs,None,digest,blocked)
for kind,with_prop in (("original",False),("variant",False),("variant",True),("portrait",False)):
 data={"kind":kind,"intent":"author direction","masterMarkdown":"ink"}
 if kind!="original":
  sha=hashlib.sha256(source).hexdigest()
  data["reference"]={"assetId":sha+".png","sha256":sha,"base64":wire["source"]}
 if with_prop:
  sha=hashlib.sha256(prop).hexdigest()
  data["propReference"]={"assetId":sha+".png","sha256":sha,"base64":wire["prop"]}
 result=run(SimpleNamespace(stopped=SimpleNamespace(is_set=lambda:False)),{"mode":"render-npc-direct-design","data":data},"cfg","hash")
 assert result["code"]==0 and base64.b64decode(result["base64"])==raw
`;
 const r=spawnSync('/usr/bin/python3',['-B','-c',py,path],{input:JSON.stringify({raw:original.toString('base64'),source:reference.toString('base64'),prop:propImage.toString('base64')})});
 assert.equal(r.status,0,r.stderr.toString());
});

test('center portrait is a valid pin only for portrait generation and keeps exact digest',()=>{
 const source={id:'named-portrait/design-test',sha256:'d'.repeat(64)};
 const portrait={kind:'portrait',intent:'기존 모습 유지',npcId:'npc.example',source};
 assert.equal(validNpcDirectDesignInput(portrait),true);
 assert.equal(validNpcDirectDesignInput({...portrait,source:{...source,id:'portrait/idle/portrait'}}),true);
 assert.equal(validNpcDirectDesignInput({...portrait,kind:'variant'}),false);
 assert.equal(validNpcDirectDesignInput({...portrait,source:{...source,id:'portrait/idle/pixel'}}),false);
});

for(const mode of ['absent','saved','unavailable','fresh','live','exited'])
 test('publication sweep: '+mode,async t=>{
  const f=dbFixture(t,{kind:'original',intent:'저장 정확히 복구'});
  const now=Date.now(),stamp=mode==='fresh'?now-10:now-24*60_000,owner=mode==='live'||mode==='exited'?765432:null;
  f.db.exec('ALTER TABLE workflow_tasks ADD COLUMN save_started_at INTEGER');
  f.db.prepare("UPDATE workflow_tasks SET status='running',updated_at=?,portrait_read_owner_pid=?,save_started_at=?,retry_count=2 WHERE task_id=?")
   .run(stamp,owner,stamp,taskId);
  let calls=0;
  const outcomes=await recoverNpcDesignPublications({dbPath:f.dbPath,now:()=>now,ownerExited:()=>mode==='exited',
   pds:{reconcileNpcDirectDesign:async claim=>{
    calls++;assert.equal(claim.claimStamp,stamp);assert.equal(claim.taskId,taskId);
    if(mode==='unavailable')throw Error('service unavailable');
    return mode==='saved'?{state:'published',resultRef:npcRawRef(id)}:{state:'absent_fenced'};
   }}});
  const r=f.db.prepare('SELECT status,result_ref,save_started_at,retry_count,portrait_read_owner_pid FROM workflow_tasks WHERE task_id=?').get(taskId);
  assert.equal(calls,['fresh','live'].includes(mode)?0:1);
  assert.equal(r.retry_count,2);
  if(mode==='saved'){
   assert.deepEqual(outcomes,[{state:'completed',taskId,resultRef:npcRawRef(id)}]);
   assert.equal(r.result_ref,npcRawRef(id));assert.equal(r.save_started_at,null);
   assert.equal(nextNpcDesignAlphaFromPath(f.dbPath)?.taskId,alphaTaskId);
  }else if(mode==='absent'||mode==='exited'){
   assert.deepEqual(outcomes,[{state:'failed',taskId,code:'NPC_DESIGN_WORKFLOW_PUBLICATION_ABSENT_FENCED'}]);
   assert.equal(r.status,'failed');assert.equal(r.save_started_at,null);assert.equal(r.portrait_read_owner_pid,null);
   assert.equal(nextNpcDesignAlphaFromPath(f.dbPath),null);
  }else{
   assert.deepEqual(outcomes,[]);assert.equal(r.status,'running');assert.equal(r.save_started_at,stamp);
  }
 });

test('standalone postprocess resumes the same completed raw prop-referenced NPC rendering',async t=>{
 const cli=await import('../postprocess/postprocess-cli.mjs');
 assert.equal(cli.npcAlphaPropReferenceContract(),true);
 const input={kind:'variant',intent:'reuse the same transparent render',npcId:owner,source:{id:sourceId,sha256:sha(reference)},propReference};
 const f=dbFixture(t,input);
 f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(npcRawRef(id),taskId);
 const next=nextNpcDesignAlphaFromPath(f.dbPath);
 assert.equal(next?.taskId,alphaTaskId);
 assert.equal(nextNpcDirectDesignFromPath(f.dbPath),null);
 const resultRef='binari/npcs/'+owner+'/design/metadata.json';
 let reuse=0;
 const outcome=await runNpcDesignAlphaFromPath({dbPath:f.dbPath,...next,
  cutout:async()=>assert.fail('native alpha needs no repeat rendering or cutout'),
  pds:{read:async()=>{reuse++;return {sha256:sha(transparent),base64:transparent.toString('base64')};},
   publish:async(_claim,{image})=>{assert.equal(image.sha256,sha(transparent));return {ok:true,resultRef};},
   reconcile:async()=>({state:'published',resultRef})}});
 assert.equal(outcome.state,'completed');
 assert.equal(reuse,1);
 assert.equal(f.db.prepare('SELECT result_ref FROM workflow_tasks WHERE task_id=?').get(taskId).result_ref,npcRawRef(id));
});
