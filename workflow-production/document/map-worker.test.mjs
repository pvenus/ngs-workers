import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mapCanonical,mapGraphMatches,mapStage,mapStagesFor,mapSchemas,validMapGraph,validMapRequest,validMapState} from './map-contract.mjs';
import {runMapFromPath} from './map-worker.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const officialRequestId='request.official.'+'f'.repeat(64), mapId='request.official.'+'e'.repeat(64);
const bytes=Buffer.from('89504e470d0a1a0a','hex');
const graph={
 title:'Ritual yard',startRegionId:'north',
 regions:['north','south'].map((id,i)=>({id,name:id,description:'Area',backgroundId:'background.'+String(i+1).repeat(64),imageSha256:sha(bytes)})),
 connections:[{id:'door',from:'north',to:'south',hit:{x:0,y:10,width:20,height:20},spawn:{x:300,y:400},label:'Next'}]
};
const collider={id:'wall',regionId:'north',rect:{x:450,y:450,width:550,height:550}};
const update=graph=>({schemaVersion:'ngs.map-update.v1',projectId:'binari',graph,mapId,expectedRevision:2});
const generate=()=>({schemaVersion:'ngs.map-generate',projectId:'binari',graph:{title:'동굴 3D',mode:'3d',
 layers:[{bundleId:'background.layers.'+'a'.repeat(64),placementRevision:2,placementOfficialRequestId:'request.official.'+'b'.repeat(64)}]}});
function fixture(t, operation, payload){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'map-worker-test-'))),dbPath=join(dir,'planner.sqlite');
 const db=new DatabaseSync(dbPath);chmodSync(dbPath,0o600);
 t.after(()=>{db.close();rmSync(dir,{force:true,recursive:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id TEXT PRIMARY KEY,state TEXT,reason TEXT,project_id TEXT,
 request_type TEXT,schema_version TEXT,payload TEXT,payload_sha256 TEXT,registered_at INTEGER);
 CREATE TABLE workflow_tasks(task_id TEXT PRIMARY KEY,official_request_id TEXT,task_input TEXT,task_type TEXT,
 task_key TEXT,worker_type TEXT,depends_on_task_id TEXT,result_ref TEXT,status TEXT,updated_at INTEGER,retry_count INTEGER,map_part_json TEXT)`);
 const keys=mapStagesFor(payload);
 const ids=keys.map(key=>'workflow.task.'+sha(mapCanonical([officialRequestId,key]))),wire=mapCanonical(payload);
 db.prepare("INSERT INTO workflow_runs VALUES(?,'planned',NULL,'binari',?,?,?,?,1)").run(officialRequestId,operation,payload.schemaVersion,wire,sha(wire));
 for(const [i,key] of keys.entries())db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,'document',?,NULL,'pending',1,0,NULL)")
   .run(ids[i],officialRequestId,wire,operation,key,ids[i-1]??null);
 return {dbPath,taskId:ids[0],ids,operation,officialRequestId,
  row:(i=0)=>db.prepare('SELECT status,result_ref,map_part_json FROM workflow_tasks WHERE task_id=?').get(ids[i]),payloadSha256:sha(wire)};
}

test('map collision edits accept old graphs, enforce bounded exact shape and preserve graph bindings',()=>{
 assert.equal(validMapGraph(graph),true);
 assert.equal(validMapRequest(generate(graph),'map.generate'),true);
 const edited={...graph,colliders:[collider]};
 assert.equal(validMapRequest(update(edited),'map.update'),true);
 assert.equal(validMapState({schemaVersion:'ngs.map-metadata.v1',projectId:'binari',mapId,officialRequestId,
  revision:3,updatedAt:1,graph:edited}),true);
 assert.equal(validMapRequest(generate({...graph,colliders:[]}),'map.generate'),true);
 assert.equal(validMapRequest({...generate(),graph:edited},'map.generate'),false);
 assert.equal(mapGraphMatches(edited,structuredClone(edited)),true);
 assert.equal(mapGraphMatches(edited,{...graph,colliders:[]}),false);
 for(const colliders of [null,undefined,[collider,collider],[{...collider,id:'Bad'}],[{...collider,regionId:'unknown'}],
  [{...collider,rect:{...collider.rect,width:551}}],[{...collider,rect:{...collider.rect,height:0.5}}],
  [{...collider,label:'Unexpected'}],Array.from({length:97},(_,i)=>({...collider,id:'wall-'+i}))]){
  assert.equal(validMapGraph({...graph,colliders}),false);
 }
});

test('map.update publishes exact collider edits without running the model; validates result receipt',async t=>{
 const payload=update({...graph,colliders:[collider,{...collider,id:"round",shape:"ellipse",rotation:51}]}),f=fixture(t,'map.update',payload);
 const resultRef='binari/cinematics/maps/'+mapId+'/3.json';
 const unexpected=()=>assert.fail('Map update must not run model or fetch images.');
 const run=await runMapFromPath({...f,render:unexpected,pds:{readMap:unexpected,readMapImage:unexpected,
  async publishMap(claim,value){
   assert.equal(claim.payloadSha256,f.payloadSha256);
   assert.equal(mapCanonical(value),mapCanonical(payload.graph));
   return {ok:true,resultRef};
  }}});
 assert.deepEqual(run,{state:'completed',taskId:f.taskId,resultRef});
 assert.equal(f.row().result_ref,resultRef);

 const malformed=fixture(t,'map.update',payload);
 const invalid=await runMapFromPath({...malformed,render:unexpected,pds:{async publishMap(){return {ok:true,resultRef:'unexpected'};}}});
 assert.equal(invalid.code,'MAP_SAVE_NOT_CONFIRMED');
 assert.equal(malformed.row().result_ref,null);
});

test('a 3D map publishes the selected layer pins without reading art or invoking CLI',async t=>{
 const payload=generate(), f=fixture(t,'map.generate',payload);
 const resultRef='binari/cinematics/maps/'+officialRequestId+'/1.json';
 const unexpected=()=>assert.fail('New map cannot call a model or read PNG bytes');
 let saves=0;
 const result=await runMapFromPath({...f,render:unexpected,pds:{readMap:unexpected,readMapImage:unexpected,
  publishMap:async(claim,graph)=>{saves++;assert.equal(claim.payloadSha256,f.payloadSha256);
   assert.deepEqual(graph,payload.graph);return {ok:true,resultRef};}}});
 assert.deepEqual(result,{state:'completed',taskId:f.taskId,resultRef});assert.equal(saves,1);
 assert.equal(f.row().status,'completed');
 for(const graph of [{...payload.graph,connections:[]},{...payload.graph,startPoint:{x:4,y:5}},
   {...payload.graph,layers:[]},{...payload.graph,layers:[...payload.graph.layers,...payload.graph.layers]}]){
  assert.equal(validMapRequest({...payload,graph},'map.generate'),false);
 }
 const old=fixture(t,'map.generate',{...payload,schemaVersion:'ngs.map-generate.v3'});
 await assert.rejects(runMapFromPath({...old,pds:{publishMap:unexpected}}),/MAP_TASK_BINDING_INVALID/);
});
