import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mapCanonical as canonical} from './map-contract.mjs';
import {storyRef,storyStage,storyPds,storyCapability,validStoryScript,validStoryRequest} from './story-contract.mjs';
import {createStoryRenderer,isStoryAuthoringOperation,validMainStoryFormat} from './story-worker.mjs';
import {documentTick,executeOnce,parseArgs} from './runner.mjs';
import {localPorts} from './local-ports.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const markdown='침묵은 무발화 지문으로 남긴다.',authoringGuide={markdown,sha256:hash(markdown)};
const guidePath=storyPds+'/guide';
const source='# 숲의 종소리\n\n## 등장인물\n- 서진: 종소리를 따라가는 무당\n\n## 배경\n- 숲속 집: 방울 소리가 멎은 곳\n\n## 핵심 프랍\n- 방울: 무겸을 떠올리게 하는 소리를 남긴 물건\n\n## 세계관\n- 없음\n\n## 이해도 핵심 행동\n- 방울 소리 듣기: 무겸이 남긴 소리를 알아본다\n\n## 사건\n### 01. 문을 두드리는 서진\n서진이 문을 두드린다.\n';
const official=c=>'request.official.'+c.repeat(64);
const oid=official('a'),existing=official('b'),previous=official('c');
const taskId='workflow.task.'+hash(canonical([oid,storyStage]));
const script={roles:[{id:'traveler',label:'나그네',description:'숲에서 종소리를 좇는 배역'}],beats:[
 {id:'opening',kind:'cinematic',roleId:null,text:'',direction:'깊은 어둠 속에 등불 하나가 켜진다.'},
 {id:'ask',kind:'dialogue',roleId:'traveler',text:'누가 거기 있소?',direction:'작고 경계하는 목소리'},
 {id:'leave',kind:'direction',roleId:null,text:'',direction:'종소리가 멎자 한 걸음 물러선다.'},
]};
const generation={schemaVersion:'ngs.story-generate.v1',projectId:'binari',title:'숲의 종소리',intent:'첫 장면은 조용하고 기이하게 시작한다.'};
const roleCast=[{...script.roles[0],npcId:'npc.seojin'}];
const revise={schemaVersion:'ngs.story-revise.v1',projectId:'binari',storyId:existing,expectedRevision:2,
 expectedOfficialRequestId:previous,instructions:'방울을 먼저 듣게 고친다.',cast:roleCast};
const update={schemaVersion:'ngs.story-update.v1',projectId:'binari',storyId:existing,expectedRevision:2,
 expectedOfficialRequestId:previous,script,bindings:{actors:[{roleId:'traveler',actorId:official('d')}],
 cinematics:[{beatId:'opening',cinematicId:official('e')}],tts:[{beatId:'ask',voiceId:official('f'),sha256:'a'.repeat(64)}]}};
function fixture(t,operation,{invalidModel=false,wrongLedger=false,unverifiedAck=false,lostAck=false,disabled=false,conflict=false,badGuide=false,chapterRevision=false,propPatch=false,backgroundPatch=false,storyPatch=false,bundleReference=false,requestedTitle}={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'story-worker-test-'))),dbPath=join(dir,'planner.sqlite');
 const db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,reason TEXT,project_id TEXT,
 request_type TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,registered_at INTEGER);
 CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_input TEXT,task_type TEXT,
 task_key TEXT,worker_type TEXT,depends_on_task_id TEXT,result_ref TEXT,status TEXT,updated_at INTEGER,retry_count INTEGER,save_started_at INTEGER)`);
 const generate=operation==='story.generate',revision=operation==='story.revise';
 const key=revision?'markdown_revise':storyStage,taskId='workflow.task.'+hash(canonical([oid,key]));
 const link=operation==='character.design';
 const chapter=operation==='story.derive';
 const {script:_script,bindings:_bindings,...baseUpdate}=update;
 const payload=storyPatch?{...baseUpdate,storyReferences:[official('f')]}:bundleReference?{...generation,references:[{id:existing,kind:'story',revision:2,officialRequestId:previous}]}:backgroundPatch?{...baseUpdate,backgroundReferences:['background.layers.'+'1'.repeat(64),'background.layers.'+'2'.repeat(64)]}:propPatch?{...baseUpdate,propReferences:['ritual-jar','bell-tool']}:link?{schemaVersion:'ngs.character-design',projectId:'binari',title:generation.title,intent:generation.intent,action:'link-npc',source:{id:existing,revision:2,officialRequestId:previous},sourceNpcId:null,imageNpcIds:['npc.seojin2','npc.seojin1']}:chapter?{...generation,schemaVersion:'ngs.story-derive',title:'아이를 받던 새벽',intent:'태항아리의 역할을 분명히 한다.',
  design:{kind:'chapter',story:{id:official('e'),revision:1,officialRequestId:official('e')},chapter:null},
  ...(chapterRevision?{storyId:existing,expectedRevision:2,expectedOfficialRequestId:previous}:{})}:generate?generation:revision?(requestedTitle?{...revise,title:requestedTitle}:revise):update;
 const wire=canonical(payload),digest=hash(wire);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',NULL,'binari',?,?,?,?,1)").run(oid,operation,payload.schemaVersion,wire,digest);
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,'document',NULL,NULL,'pending',1,0,NULL)").run(taskId,oid,wrongLedger?wire+' ':wire,operation,key);
 const resultRef=revision?'markdown.transient.'+hash(source):storyRef(generate||chapter&&!chapterRevision?oid:existing,link,null,payload.design);
 const inputs=[],calls=[];
 const render=async input=>{
  inputs.push(input);
  return invalidModel?{script,bindings:{actors:[{roleId:'traveler',actorId:official('1')}]}}:{markdown:source};
 };
 const row=()=>db.prepare('SELECT status,result_ref,updated_at,save_started_at FROM workflow_tasks').get();
 const pds=localPorts({async transport({method,path,body,port}){
  calls.push([method,path]);assert.equal(port,8030);assert.ok([storyPds,guidePath,storyPds+'/context'].includes(path));
  if(method==='GET')return {enabled:!disabled,schemaVersion:storyCapability};
  assert.equal(row().status,'running');
  const claim={taskId,officialRequestId:oid,projectId:'binari',claimStamp:row().updated_at,payloadSha256:digest};
  if(path===guidePath){
   assert.ok(generate||revision||chapter);assert.deepEqual(body,{claim});
   return badGuide?{...authoringGuide,sha256:'0'.repeat(64)}:authoringGuide;
  }
  if(path===storyPds+'/context'){
   assert.ok(revision||chapter||bundleReference);assert.deepEqual(body,{claim});
   if(bundleReference)return {npcs:[],continuity:[{kind:'story',title:'선대 이야기',markdown:source,
    chapters:[{id:official('e'),title:'첫 장',markdown:'# 챕터'}],
    dialogues:[{id:official('f'),chapterId:official('e'),title:'첫 대사',markdown:'# 대사'}]}]};
   if(chapter)return {mainStory:{title:'비나리',markdown:source},priorMarkdown:chapterRevision?'# 현재 챕터\n\n태항아리를 놓는다.\n':null};
   return {title:requestedTitle??'숲의 종소리',intent:'조용한 도입',priorMarkdown:source,
    npcs:[{npcId:'npc.seojin',profile:{name:'서진',voice:'짧고 무게 있는 말투'}}]};
  }
  assert.deepEqual(body,{claim,content:link||propPatch||backgroundPatch||storyPatch?{}:generate||revision||chapter?{markdown:source}:{script}});
  if(conflict)throw Error('STORY_REVISION_OR_PIN_CONFLICT');
  if(unverifiedAck)db.prepare("UPDATE workflow_tasks SET save_started_at=?").run(row().updated_at);
  else db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=?").run(resultRef);
  if(lostAck)throw Error('connection lost after storage');
  return {ok:true,resultRef};
 }});
 const rendererFor=(generate||revision||chapter)?()=>render:()=>assert.fail('Story update must not instantiate a renderer');
 return {dbPath,pds,operation,taskId,officialRequestId:oid,row,resultRef,calls,inputs,render,rendererFor};
}
test('resident story generation passes exact title, intent and verified published guide to typed renderer',async t=>{
 const f=fixture(t,'story.generate');
 assert.equal(parseArgs(['--run','--db',f.dbPath,'--operation',f.operation]).operation,f.operation);
 assert.deepEqual(await documentTick(f),{state:'completed',taskId,resultRef:f.resultRef,operation:f.operation});
 assert.deepEqual(f.inputs,[{title:generation.title,intent:generation.intent,designMode:'main',authoringGuide}]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',guidePath],['POST',storyPds]]);
});
test('story update is deterministic and sends only the exact selected revision script',async t=>{
 const f=fixture(t,'story.update');
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',storyPds]]);
});
test('formal revision reads the selected NPC and pinned script, then invokes the typed renderer once',async t=>{
 const f=fixture(t,'story.revise');
 assert.equal((await documentTick(f)).state,'completed');
 assert.equal(f.inputs.length,1);
 assert.equal(f.inputs[0].instructions,revise.instructions);
 assert.equal(f.inputs[0].priorMarkdown,source);
 assert.equal(f.inputs[0].cast,undefined);
 assert.equal(f.inputs[0].npcs[0].profile.voice,'짧고 무게 있는 말투');
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',guidePath],['POST',storyPds+'/context'],['POST',storyPds]]);
});
test('revision keeps the title as request context but submits Markdown only to staging',async t=>{
 const f=fixture(t,'story.revise',{requestedTitle:'직접 정한 이름'});
 assert.equal((await documentTick(f)).state,'completed');
 assert.equal(f.inputs[0].title,'직접 정한 이름');
 assert.equal(f.inputs.length,1);
});
test('main story prompt uses the requested title, without rejecting a valid document for title mismatch',async()=>{
 const renamed='바람이 멎은 곳';
 const render=createStoryRenderer({execute:async({prompt})=>{
  assert.match(prompt,/input `title` verbatim/);
  assert.match(prompt,/old heading in `priorMarkdown` is context only/);
  const values=JSON.parse(prompt.split('\n\n').at(-1));
  assert.equal(values.title,renamed);
  if(values.priorMarkdown)assert.equal(values.priorMarkdown,source);
  return {markdown:source};
 }});
 for(const priorMarkdown of [undefined,source])
  assert.deepEqual(await render({designMode:'main',title:renamed,priorMarkdown}),{markdown:source});
});
test('Story AI cannot supply resource bindings',async t=>{
 const f=fixture(t,'story.generate',{invalidModel:true});
 assert.deepEqual(await executeOnce(f),{state:'failed',taskId,code:'STORY_CLI_OUTPUT_INVALID',stage:'render'});
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',guidePath]]);
 assert.equal(f.row().status,'failed');
});
test('mismatched master-concept bytes fail before Codex and before publication',async t=>{
 const f=fixture(t,'story.generate',{badGuide:true});
 assert.deepEqual(await executeOnce(f),{state:'failed',taskId,code:'STORY_AUTHORING_GUIDE_UNAVAILABLE',stage:'guide'});
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',guidePath]]);
});
test('Story PDS preflight prevents a claim; exact task binding prevents render for corrupt rows',async t=>{
 const disabled=fixture(t,'story.generate',{disabled:true}),bad=fixture(t,'story.generate',{wrongLedger:true});
 assert.equal((await executeOnce(disabled)).state,'not_claimable');
 await assert.rejects(executeOnce(bad),{message:'STORY_TASK_BINDING_INVALID'});
 for(const f of [disabled,bad]){
  assert.equal(f.row().status,'pending');assert.deepEqual(f.inputs,[]);assert.deepEqual(f.calls,[['GET',storyPds]]);
 }
});
test('PDS publication ownership is preserved when acknowledgement is missing; exact commit can be observed',async t=>{
 const unresolved=fixture(t,'story.update',{unverifiedAck:true}),saved=fixture(t,'story.update',{lostAck:true});
 assert.equal((await documentTick(unresolved)).state,'requires_reconciliation');
 assert.equal(unresolved.row().status,'running');assert.ok(unresolved.row().save_started_at);
 assert.equal((await documentTick(saved)).state,'completed');
});
test('explicit stale revision refusal settles the running Story update attempt',async t=>{
 const f=fixture(t,'story.update',{conflict:true});
 assert.equal((await documentTick(f)).code,'STORY_REVISION_OR_PIN_CONFLICT');
 assert.equal(f.row().status,'failed');
});
test('script validates ordered distinct beats, casting roles and staging/spoken constraints',()=>{
 assert.equal(validStoryScript(script),true);
 const replace=(index,patch)=>({...script,beats:script.beats.map((b,i)=>i===index?{...b,...patch}:b)});
 for(const [index,patch] of [[0,{roleId:'traveler'}],[0,{text:'대사'}],[0,{kind:'action'}],[0,{id:'ask'}],
  [1,{roleId:'missing'}],[1,{text:''}],[1,{direction:''}],[2,{id:'Non-slug'}],[1,{executedActor:official('a')}]]){
  assert.equal(validStoryScript(replace(index,patch)),false);
 }
 assert.equal(validStoryScript({...script,roles:[...script.roles,script.roles[0]]}),false);
});
test('Story metadata update rejects duplicate, stale-kind or external-looking binding IDs',()=>{
 assert.equal(validStoryRequest(update,'story.update'),true);
 for(const bad of [{actors:[{roleId:'missing',actorId:official('d')}]},{actors:[{roleId:'traveler',actorId:'/tmp/actor'}]},
  {tts:[{beatId:'leave',voiceId:official('a'),sha256:'f'.repeat(64)}]},
  {cinematics:[{beatId:'ask',cinematicId:official('e')}]},{actors:[...update.bindings.actors,...update.bindings.actors]}]){
  assert.equal(validStoryRequest({...update,bindings:{...update.bindings,...bad}},'story.update'),false);
 }
});
test('main authoring makes one Markdown result, not a script or cast',async()=>{
 const seen=[];
 const render=createStoryRenderer({execute:async args=>{seen.push(args);return {markdown:source};}});
 const input={title:generation.title,intent:generation.intent,designMode:'main',authoringGuide};
 assert.deepEqual(await render(input),{markdown:source});
 const [{prompt,outputSchema}]=seen;
 assert.deepEqual(JSON.parse(prompt.split('\n\n').at(-1)),input);
 assert.match(prompt,/Do not output a separate cast list/);
 assert.deepEqual(Object.keys(outputSchema.properties),['markdown']);
 assert.equal(outputSchema.additionalProperties,false);
 const invalid=createStoryRenderer({execute:async()=>({markdown:source,script})});
 await assert.rejects(invalid(input),{message:'STORY_CLI_OUTPUT_INVALID'});
});

test('CLI renderer routing selects Codex authorship for Story generate and revise, not direct update',()=>{
 for(const operation of ['story.generate','story.revise'])assert.equal(isStoryAuthoringOperation(operation),true);
 for(const operation of ['story.update','npc.planning.update'])assert.equal(isStoryAuthoringOperation(operation),false);
});

test('main Markdown includes character continuity only when the user linked a reference',async()=>{
 const observations=[];
 const render=createStoryRenderer({execute:async args=>{observations.push(args);return {markdown:source};}});
 const continuity=[{kind:'character-overview',title:'명선',script}];
 for(const refs of [{},{continuity}]){
  assert.deepEqual(await render({designMode:'main',title:'명선의 선택',intent:'주요 사건',...refs,authoringGuide}),{markdown:source});
 }
 for(const {prompt,outputSchema} of observations){
  assert.match(prompt,/inside the Markdown document/);
  assert.match(prompt,/not as an assignment list/);
  assert.deepEqual(Object.keys(outputSchema.properties),['markdown']);
 }
 assert.equal(JSON.parse(observations[0].prompt.split('\n\n').at(-1)).continuity,undefined);
 assert.deepEqual(JSON.parse(observations[1].prompt.split('\n\n').at(-1)).continuity,continuity);
});

test('character overview, regeneration and plan author one independent Markdown original',async()=>{
 const calls=[];
 const generate=createStoryRenderer({execute:async args=>{calls.push(args);return {markdown:source};}});
 for(const [designMode,previous] of [['character-overview',null],['character-overview',{title:'명선',markdown:source,intent:'원래 요청'}],['character-plan',{title:'명선',markdown:source,intent:'원래 요청'}]]){
  const input={designMode,priorCharacter:previous,title:'명선',intent:'한 가지 변화',authoringGuide};
  assert.deepEqual(await generate(input),{markdown:source});
  const call=calls.at(-1);
  assert.deepEqual(Object.keys(call.outputSchema.properties),['markdown']);
  assert.deepEqual(JSON.parse(call.prompt.split('\n\n').at(-1)),input);
 }
});

test('chapter creation and regeneration use only pinned Markdown and publish the same source contract',async t=>{
 for(const chapterRevision of [false,true]){
  const f=fixture(t,'story.derive',{chapterRevision});
  assert.equal((await documentTick(f)).state,'completed');
  assert.equal(f.inputs[0].designMode,'chapter');
  assert.equal(f.inputs[0].mainStory.markdown,source);
  assert.equal(f.inputs[0].priorMarkdown,chapterRevision?'# 현재 챕터\n\n태항아리를 놓는다.\n':null);
  assert.ok(!Object.hasOwn(f.inputs[0],'cast')&&!Object.hasOwn(f.inputs[0],'npcs'));
  assert.deepEqual(f.calls,[['GET',storyPds],['POST',guidePath],['POST',storyPds+'/context'],['POST',storyPds]]);
 }
 const render=createStoryRenderer({execute:async request=>{
  assert.deepEqual(request.outputSchema.required,['markdown']);
  for(const rule of ['invariant role','intact and broken','complete replacement MD','## 필수 배경','## 필수 프랍','- **항목명** — 역할과 필수 상태','Never use a Markdown table'])assert.ok(request.prompt.includes(rule));
  return {markdown:source};
 }});
 assert.deepEqual(await render({designMode:'chapter',mainStory:{markdown:source},priorMarkdown:source,authoringGuide}),{markdown:source});
});

test('NPC image links publish only metadata with no guide, context, or renderer',async t=>{
 const f=fixture(t,'character.design');
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',storyPds]]);
});

test('batch prop references are metadata only; no context, guide, or renderer',async t=>{
 const f=fixture(t,'story.update',{propPatch:true});
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',storyPds]]);
});

test('batch background references are metadata only; no context, guide, or renderer',async t=>{
 const f=fixture(t,'story.update',{backgroundPatch:true});
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',storyPds]]);
});

test('one main-story reference sends its full published scene and dialogue bundle to the renderer',async t=>{
 const f=fixture(t,'story.generate',{bundleReference:true});
 assert.equal((await documentTick(f)).state,'completed');
 assert.equal(f.inputs[0].continuity.length,1);
 assert.equal(f.inputs[0].continuity[0].chapters[0].markdown,'# 챕터');
 assert.equal(f.inputs[0].continuity[0].dialogues[0].markdown,'# 대사');
});
test('story link edit sends no document-generation request',async t=>{
 const f=fixture(t,'story.update',{storyPatch:true});
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
 assert.deepEqual(f.calls,[['GET',storyPds],['POST',storyPds]]);
});

test('creation and regeneration share the same ordered main-story format',async()=>{
 const legacy='# 이야기\n\n## 시대 배경\n오래된 마을.';
 assert.equal(validMainStoryFormat(source),true);
 assert.equal(validMainStoryFormat(source.replace('- 서진: 종소리를 따라가는 무당','- 없음').replace('- 숲속 집: 방울 소리가 멎은 곳','- 없음')),true);
 assert.equal(validMainStoryFormat(source.replace(/- 방울: [^\n]+/u,'- 없음').replace(/- 방울 소리 듣기: [^\n]+/u,'- 없음')),true);
 const invalids=[
  legacy,
  source.replace('## 배경','## 배경과 세계관'),
  source.replace('## 세계관','## 배경'),
  source.replace('## 사건','## 스토리'),
  source.replace(/## 핵심 프랍[\s\S]*?(?=## 세계관)/u,''),
  source.replace(/## 이해도 핵심 행동[\s\S]*?(?=## 사건)/u,''),
  source.replace('- 방울: 무겸을 떠올리게 하는 소리를 남긴 물건','- 방울만 나열'),
  source.replace('- 방울 소리 듣기: 무겸이 남긴 소리를 알아본다','- 방울 소리 듣기'),
  source.replace('- 방울: 무겸을 떠올리게 하는 소리를 남긴 물건','- 방울: 설명\n- 방울: 중복 설명'),
  source.replace('## 사건','## 사건 흐름'),
  source.replace('- 서진: 종소리를 따라가는 무당','서진은 문을 연다.'),
  source.replace('- 서진: 종소리를 따라가는 무당','- 서진: 역할\n- 서진: 다른 역할'),
  source.replace('- 숲속 집: 방울 소리가 멎은 곳','숲속 집에서 벌어진다.'),
  source.replace('- 숲속 집: 방울 소리가 멎은 곳','- 숲속 집: 첫 역할\n- 숲속 집: 중복 역할'),
  source.replace('### 01.','### 02.'),
  source.replace('서진이 문을 두드린다.','### 02. 뒤늦은 답\n안에서 답이 들린다.'),
 ];
 assert.equal(validMainStoryFormat(source+'\n### 02. 뒤늦은 답\n안에서 답이 들린다.\n'),true);
 for(const invalid of invalids)assert.equal(validMainStoryFormat(invalid),false,invalid);
 for(const input of [{designMode:'main',intent:'숲의 이야기'},{designMode:'main',priorMarkdown:legacy}]){
  const render=createStoryRenderer({execute:async ({prompt})=>{
   for(const label of ['등장인물','배경','핵심 프랍','세계관','이해도 핵심 행동','사건'])assert.ok(prompt.includes('## '+label+'\n'));
   for(const rule of ['80%','100% 숙명','이름: 내용','관찰'])assert.ok(prompt.includes(rule),rule);
   return {markdown:source};
  }});
  assert.deepEqual(await render(input),{markdown:source});
  const invalid=createStoryRenderer({execute:async()=>({markdown:legacy})});
  await assert.rejects(invalid(input),{message:'STORY_CLI_OUTPUT_INVALID'});
 }
});

test('dialogue receives the linked character overview and detail plans but writes only line Markdown',async()=>{
 const clean=['- **명선** [감정: 경계]: 불은 아직 옮기지 마라.', '- **온이 어머니** [감정: 불안]: 날이 밝을 때까지만 기다려 주세요.', '- **명선** [감정: 결심]: 이제 가거라.'].join('\n');
 const input={designMode:'dialogue',mainStory:{markdown:'# 스토리'},chapter:{markdown:'# 챕터\n마당에서 불을 지킨다. 집 안에서 어머니와 대화한다. 새벽에 문 앞에서 인사한다.'},title:'챕터 전체 대사',intent:'집 안의 대사 한 줄을 짧게',
  characters:[{overview:{title:'명선',markdown:'조용히 결심하는 사람'},plans:[
   {title:'노년의 명선',markdown:'감정을 숨기려 할수록 말이 짧아진다.'},
   {title:'어린 명선',markdown:'낯선 사람에게 호칭을 먼저 묻는다.'}
  ]}]};
 const render=createStoryRenderer({execute:async request=>{
  assert.deepEqual(request.outputSchema.required,['markdown']);
  assert.ok(request.prompt.includes('기존 문장을 복사'));
  assert.match(request.prompt,/말투·호칭·관계/);
  assert.match(request.prompt,/처음부터 끝까지.*사건 순서대로.*단일 대본 한 편/);
  assert.match(request.prompt,/그 장면만 출력하지 않는다/);
  assert.deepEqual(JSON.parse(request.prompt.split('\n\n').at(-1)),input);
  return {markdown:clean};
 }});
 assert.deepEqual(await render(input),{markdown:clean});
 for(const output of [{script},{markdown:'- **명선**: 대사'}, {markdown:'### 굿\n'+clean},{markdown:clean+'\n\n지문'}]){
  const rejected=createStoryRenderer({execute:async()=>output});
  await assert.rejects(rejected(input),/STORY_CLI_OUTPUT_INVALID/);
 }
});
