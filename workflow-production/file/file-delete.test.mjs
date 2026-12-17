import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteCommandFromPlannedTask,exactDeleteTarget} from './file-delete.mjs';
import {localPorts,conceptCategoryPath,deletePath} from './local-ports.mjs';

const conceptPlan={type:'concept.category-delete',key:'category_delete',workerType:'file',input:{categoryId:'category.add.494e3549a0f262e04c571ad4'}};
const npcPlan={type:'npc.delete-folder',key:'delete',workerType:'file',input:{npcId:'npc.ch1_dajeong',scope:'exact-npc-folder',preserveRequestHistory:true,noOldDataReuse:true}};
const binding={officialRequestId:'request.official.'+'f'.repeat(64),taskId:'workflow.task.'+'a'.repeat(64),projectId:'binari',payloadSha256:'b'.repeat(64),claimStamp:1};

test('both typed Planner tasks adapt to one machine-only operation with one target per claim',async()=>{
 const calls=[];
 const pds=localPorts({transport:opts=>{calls.push(opts);return {ok:true};}});
 for(const [task,kind,id,path,field] of [
  [conceptPlan,'concept-category',conceptPlan.input.categoryId,conceptCategoryPath,'categoryId'],
  [npcPlan,'npc-directory',npcPlan.input.npcId,deletePath,'npcId'],
 ]){
  const command=deleteCommandFromPlannedTask(task);
  assert.deepEqual(command,{operation:'file.delete',targets:[{kind,id}]});
  assert.deepEqual(await pds.deleteTargets(command,binding),{ok:true});
  assert.deepEqual(calls.at(-1),{port:8030,path,method:'POST',body:{claim:{...binding,[field]:id}},deadline:120000});
 }
 assert.deepEqual(exactDeleteTarget(deleteCommandFromPlannedTask({...npcPlan,input:{...npcPlan.input,npcId:'npc.'+'a'.repeat(196)}})).id,'npc.'+'a'.repeat(196));
});

test('rejects forged paths, instructions, extra fields and multi-target envelopes before dispatch',async()=>{
 const pds=localPorts({transport:()=>assert.fail('must not dispatch')});
 const command=deleteCommandFromPlannedTask(conceptPlan);
 const target=command.targets[0];
 for(const input of [
  {...command,instructions:'delete all'}, {...command,targets:[]}, {...command,targets:[target,target]},
  {...command,targets:[{...target,id:'/tmp/live'}]}, {...command,targets:[{...target,id:'../other'}]},
  {...command,targets:[{...target,id:'nice title'}]}, {...command,targets:[{...target,id:'foo\\bar'}]},
  {...command,targets:[{...target,id:'category.foo\n'}]}, {...command,targets:[{...target,path:'concept/other'}]},
  {...command,targets:[{...target,kind:'arbitrary-directory'}]}, {...command,operation:'delete'},
 ])await assert.rejects(pds.deleteTargets(input,binding),/WORKFLOW_DELETE_TARGET_INVALID/);
 assert.throws(()=>deleteCommandFromPlannedTask({...conceptPlan,input:{...conceptPlan.input,scope:'all'}}),/WORKFLOW_DELETE_TARGET_INVALID/);
});

test('common delete sends one exact scene-sequence directory and rejects changed ownership pins',async()=>{
 const sourceSha256='a'.repeat(64),sequenceId='request.official.'+'b'.repeat(64);
 const target={root:'canonical-files/binari/cinematics',kind:'directory',path:'scenes/'+sourceSha256+'/sequences/'+sequenceId};
 const input={target,expected:{sourceSha256,sequenceId}};
 const task={type:'file.delete',key:'file_delete',workerType:'file',input};
 const command=deleteCommandFromPlannedTask(task);
 assert.deepEqual(command,{operation:'file.delete',targets:[{kind:'cinematic-directory',id:target.path}]});
 const calls=[];
 const pds=localPorts({singleTarget:true,transport:opts=>{calls.push(opts);return {ok:true};}});
 await pds.deleteTargets(command,binding,'file.delete');
 assert.deepEqual(calls[0].body,{claim:binding,target});
 for(const expected of [{sourceSha256},{sourceSha256,sequenceId:'request.official.'+'c'.repeat(64)},
   {sourceSha256:'d'.repeat(64),sequenceId}]){
   assert.throws(()=>deleteCommandFromPlannedTask({...task,input:{target,expected}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
 }
});

test('motion preset delete sends only the exact pinned directory and rejects unsafe scope or metadata',async()=>{
 const target={root:'canonical-files/binari/motion-presets',kind:'directory',path:'Walk-2d_v1'};
 const expected={presetSha256:'a'.repeat(64)};
 const planned={type:'file.delete',key:'file_delete',workerType:'file',input:{target,expected}};
 const command=deleteCommandFromPlannedTask(planned);
 assert.deepEqual(command,{operation:'file.delete',targets:[{kind:'motion-preset-directory',id:target.path}]});
 const calls=[];
 const pds=localPorts({singleTarget:true,transport:opts=>{calls.push(opts);return {ok:true};}});
 await pds.deleteTargets(command,binding,'file.delete');
 assert.deepEqual(calls[0].body,{claim:binding,target});
 for(const path of ['assets','mEtA','PRESETS','../walk','walk/child','walk\\child','walk\n','a'.repeat(129)]){
  assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target:{...target,path},expected}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
  assert.throws(()=>exactDeleteTarget({...command,targets:[{...command.targets[0],id:path}]}),/WORKFLOW_DELETE_TARGET_INVALID/);
 }
 for(const pin of [{},{presetSha256:'A'.repeat(64)},{...expected,revision:2},{presetSha256:'a'.repeat(64)+'\n'}]){
  assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target,expected:pin}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
 }
 assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target:{...target,kind:'file'},expected}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
});

for(const [section,scope] of [['ui-assets','ui'],['titles','title']])
 test(scope+' deletion accepts only the exact pinned official directory',async()=>{
 const target={root:'canonical-files/binari/'+section,kind:'directory',path:'request.official.'+'b'.repeat(64)};
 const expected={sha256:'a'.repeat(64)};
 const planned={type:'file.delete',key:'file_delete',workerType:'file',input:{target,expected}};
 const command=deleteCommandFromPlannedTask(planned);
 assert.deepEqual(command,{operation:'file.delete',targets:[{kind:scope+'-directory',id:target.path}]});
 const calls=[];
 const pds=localPorts({singleTarget:true,transport:opts=>{calls.push(opts);return {ok:true};}});
 await pds.deleteTargets(command,binding,'file.delete');
 assert.deepEqual(calls[0].body,{claim:binding,target});
 for(const path of ['assets','metadata.json','../'+target.path,target.path+'/child',target.path+'\n','request.official.'+'B'.repeat(64)]){
  assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target:{...target,path},expected}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
  assert.throws(()=>exactDeleteTarget({...command,targets:[{...command.targets[0],id:path}]}),/WORKFLOW_DELETE_TARGET_INVALID/);
 }
 for(const pin of [{},{sha256:'A'.repeat(64)},{sha256:'a'.repeat(64)+'\n'},{...expected,revision:1}]){
  assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target,expected:pin}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
 }
 assert.throws(()=>deleteCommandFromPlannedTask({...planned,input:{target:{...target,kind:'file'},expected}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
});

test('layer folder deletion requests the shared exact-target PDS capability and transport',async()=>{
 const target={root:'canonical-files/binari/background-layers',path:'background.layers.'+'a'.repeat(64),kind:'directory'};
 const expected={revision:2,officialRequestId:'request.official.'+'b'.repeat(64)};
 const command=deleteCommandFromPlannedTask({type:'file.delete',key:'file_delete',workerType:'file',input:{target,expected}});
 const family=[{id:'background.layers.'+'c'.repeat(64),officialRequestId:'request.official.'+'d'.repeat(64),revision:3}];
 const plan=pins=>({type:'file.delete',key:'file_delete',workerType:'file',input:{target,expected:pins}});
 assert.deepEqual(deleteCommandFromPlannedTask(plan({...expected,family})),command);
 for(const bad of [[...family,...family],[{...family[0],id:target.path}],[{...family[0],revision:0}]]){
  assert.throws(()=>deleteCommandFromPlannedTask(plan({...expected,family:bad})),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
 }
 const calls=[];
 const pds=localPorts({singleTarget:true,transport:opts=>{
  calls.push(opts);return opts.method==='GET'?{enabled:true,schemaVersion:'workflow.single-target-delete.v1',roots:[target.root]}:{ok:true};
 }});
 assert.equal(await pds.capability(undefined,'file.delete',target.root),true);
 assert.match(calls[0].path,/\/background-layer$/);
 await pds.deleteTargets(command,binding,'file.delete');
 assert.deepEqual(calls[1].body,{claim:binding,target});
});

test('story direction sends only its pinned directory through the claimed storage route',async()=>{
 const id=n=>'request.official.'+n.repeat(64),target={root:'canonical-files/binari/stories',path:id('a')+'/directions/'+id('b'),kind:'directory'};
 const task={type:'file.delete',key:'file_delete',workerType:'file',input:{target,expected:{officialRequestId:id('b'),sha256:'c'.repeat(64)}}};
 const command=deleteCommandFromPlannedTask(task);
 assert.deepEqual(command.targets,[{kind:'story-direction-directory',id:target.path}]);
 const calls=[];
 const pds=localPorts({singleTarget:true,transport:async r=>{calls.push(r);return {ok:true};}});
 await pds.deleteTargets(command,binding,'file.delete');
 assert.deepEqual(calls.at(-1).body,{claim:binding,target});
 assert.throws(()=>deleteCommandFromPlannedTask({...task,input:{...task.input,expected:{...task.input.expected,officialRequestId:id('f')}}}),/NGS_FILE_DELETE_PAYLOAD_INVALID/);
});
