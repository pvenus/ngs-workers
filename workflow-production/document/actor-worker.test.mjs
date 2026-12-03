import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mapCanonical as canonical} from './map-contract.mjs';
import {actorRef,actorStage,actorPds,actorCapability,validActorRequest} from './actor-contract.mjs';
import {createActorRenderer} from './actor-worker.mjs';
import {documentTick,executeOnce,parseArgs} from './runner.mjs';
import {localPorts} from './local-ports.mjs';

const hash=v=>createHash('sha256').update(v).digest('hex');
const official=c=>'request.official.'+c.repeat(64);
const oid=official('a'),existing=official('b'),previous=official('c');
const taskId='workflow.task.'+hash(canonical([oid,actorStage]));
const slots={nw:null,n:null,ne:null,w:{folderPath:'npcs/npc.seojin/spritesheets/'+previous+'/se/pixel/frames'},e:null,sw:null,s:null,se:null};
const settings={name:'서진',npcId:'npc.seojin',tts:{id:official('d'),sha256:'e'.repeat(64)},motions:[{key:'walk',framePercent:30,slots}]};
const generation={schemaVersion:'ngs.actor-generate.v1',projectId:'binari',settings,intent:'무당인 배우의 신중한 보행을 표현한다.'};
function fixture(t,operation,{invalidModel=false,wrongLedger=false,unverifiedAck=false,lostAck=false,unexpectedAck=false,disabled=false,conflict=false}={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'actor-worker-test-'))),dbPath=join(dir,'planner.sqlite');
 const db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,reason TEXT,project_id TEXT,
 request_type TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,registered_at INTEGER);
 CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_input TEXT,task_type TEXT,
 task_key TEXT,worker_type TEXT,depends_on_task_id TEXT,result_ref TEXT,status TEXT,updated_at INTEGER,retry_count INTEGER,save_started_at INTEGER)`);
 const generate=operation==='actor.generate';
 const payload=generate?generation:{schemaVersion:'ngs.actor-update.v1',projectId:'binari',actorId:existing,expectedRevision:2,
  expectedOfficialRequestId:previous,settings:{...settings,motions:[{...settings.motions[0],durationMs:1250}],movement:{walkSpeed:80,runSpeed:160}},characterNotes:'대사를 짧게 한다.'};
 const wire=canonical(payload),digest=hash(wire);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',NULL,'binari',?,?,?,?,1)").run(oid,operation,payload.schemaVersion,wire,digest);
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,'document',NULL,NULL,'pending',1,0,NULL)").run(taskId,oid,wrongLedger?wire+' ':wire,operation,actorStage);
 const resultRef=actorRef(generate?oid:existing);
 const inputs=[],calls=[],notes=generate?'차분하고 신중하게 걷는다.':payload.characterNotes;
 const render=async input=>{
  inputs.push(input);
  return invalidModel?{characterNotes:notes,settings:{name:'unauthorized change'}}:{characterNotes:notes};
 };
 const row=()=>db.prepare('SELECT status,result_ref,updated_at,save_started_at FROM workflow_tasks').get();
 const pds=localPorts({async transport({method,path,body,port}){
  calls.push([method,path]);assert.equal(port,8030);assert.equal(path,actorPds);
  if(method==='GET')return {enabled:!disabled,schemaVersion:actorCapability};
  assert.equal(row().status,'running');
  assert.deepEqual(body,{claim:{taskId,officialRequestId:oid,projectId:'binari',claimStamp:row().updated_at,payloadSha256:digest},
   content:{characterNotes:notes}});
  if(conflict)throw Error('ACTOR_REVISION_OR_PIN_CONFLICT');
  if(unverifiedAck)db.prepare("UPDATE workflow_tasks SET status='saving',save_started_at=?").run(row().updated_at);
  else db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=?").run(resultRef);
  if(lostAck)throw Error('connection lost after storage');
  return {ok:true,resultRef:unexpectedAck?'bad-path':resultRef};
 }});
 const rendererFor=generate?()=>render:()=>assert.fail('Actor update must not instantiate a renderer');
 return {dbPath,pds,operation,taskId,officialRequestId:oid,row,resultRef,calls,inputs,render,rendererFor};
}
test('resident claims Actor generation, calls typed renderer and gives PDS only exact claim and notes',async t=>{
 const f=fixture(t,'actor.generate');
 assert.equal(parseArgs(['--run','--db',f.dbPath,'--operation',f.operation]).operation,f.operation);
 assert.deepEqual(await documentTick(f),{state:'completed',taskId,resultRef:f.resultRef,operation:f.operation});
 assert.deepEqual(f.inputs,[{settings,intent:generation.intent}]);
 assert.deepEqual(f.calls,[['GET',actorPds],['POST',actorPds]]);
});
test('actor update is model-free and produces only specified metadata notes',async t=>{
 const f=fixture(t,'actor.update');
 assert.equal((await documentTick(f)).state,'completed');
 assert.deepEqual(f.inputs,[]);
});
test('CLI result cannot override bound settings',async t=>{
 const f=fixture(t,'actor.generate',{invalidModel:true});
 assert.deepEqual(await executeOnce(f),{state:'failed',taskId,code:'ACTOR_CLI_OUTPUT_INVALID',stage:'render'});
 assert.deepEqual(f.calls,[['GET',actorPds]]);
 assert.equal(f.row().status,'failed');
});
test('capability denial and mismatched stored payload make no model calls',async t=>{
 const disabled=fixture(t,'actor.generate',{disabled:true}),bad=fixture(t,'actor.generate',{wrongLedger:true});
 assert.equal((await executeOnce(disabled)).state,'not_claimable');
 await assert.rejects(executeOnce(bad),{message:'ACTOR_TASK_BINDING_INVALID'});
 for(const f of [disabled,bad]){
  assert.equal(f.row().status,'pending');assert.deepEqual(f.inputs,[]);assert.deepEqual(f.calls,[['GET',actorPds]]);
 }
});
test('unconfirmed PDS save remains owned by PDS and exact post-commit ACK loss reconciles',async t=>{
 const unresolved=fixture(t,'actor.update',{unverifiedAck:true}),saved=fixture(t,'actor.update',{lostAck:true});
 assert.equal((await documentTick(unresolved)).state,'requires_reconciliation');
 assert.equal(unresolved.row().status,'saving');assert.ok(unresolved.row().save_started_at);
 assert.equal((await documentTick(saved)).state,'completed');
});
test('exact stale revision refusal settles only the running attempt',async t=>{
 const f=fixture(t,'actor.update',{conflict:true});
 assert.equal((await documentTick(f)).code,'ACTOR_REVISION_OR_PIN_CONFLICT');
 assert.equal(f.row().status,'failed');
});
test('only same-NPC exact typed frame folders and distinct motion keys are admitted to renderer',()=>{
 const changed=(motion,other=[])=>({...generation,settings:{...settings,motions:[motion,...other]}});
 assert.equal(validActorRequest(generation,'actor.generate'),true);
 for(const folderPath of [slots.w.folderPath+'/0000.png',slots.w.folderPath.replace('npc.seojin','npc.other'),
  'npcs/npc.seojin/i2v-animations/foo/video.mp4','npcs/npc.seojin/assets/animation-frames/idle/../se']){
  assert.equal(validActorRequest(changed({key:'walk',slots:{...slots,w:{folderPath}}}),'actor.generate'),false);
 }
 assert.equal(validActorRequest(changed({key:'walk',slots},[{key:'Walk',slots}]),'actor.generate'),false);
});
test('one motion accepts both independent frame lanes and rejects ambiguous motion structures',()=>{
 const quarter=Object.fromEntries(Object.entries(slots).map(([d])=>[d,null]));
 const v={key:'walk',variants:{pixel:slots,quarter}};
 const check=motion=>validActorRequest({...generation,settings:{...settings,motions:[motion]}},'actor.generate');
 assert.equal(check(v),true);
 assert.equal(check({...v,slots}),false);
 assert.equal(check({key:'walk',variants:{pixel:slots}}),false);
 assert.equal(check({key:'walk',variants:{...v.variants,quarter:{...quarter,e:{folderPath:'npcs/npc.other/assets/animation-frames/idle/run/e'}}}}),false);
});
test('Actor uses typed Codex schema without adding writable settings or asset tools',async()=>{
 const results=[];
 const renderer=createActorRenderer({execute:async args=>{results.push(args);return {characterNotes:'배우 설정.'};}});
 const data={settings,intent:generation.intent};
 assert.deepEqual(await renderer(data),{characterNotes:'배우 설정.'});
 const [{prompt,outputSchema}]=results;
 assert.deepEqual(JSON.parse(prompt.split('\n\n').at(-1)),data);
 assert.deepEqual(outputSchema,{type:'object',properties:{characterNotes:{type:'string'}},required:['characterNotes'],additionalProperties:false});
});
