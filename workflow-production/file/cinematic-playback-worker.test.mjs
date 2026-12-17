import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {validFileUpdate,validateFileUpdate} from './file-update-envelope.mjs';
import {executeOnce,parseArgs,pollOnce} from './runner.mjs';
import {playbackKey,playbackSchema,playbackType,manifestMutationScopes,cinematicRemoveType,propMotionRemoveType,runPlaybackFromPath} from './cinematic-playback-worker.mjs';
import {cinematicPlaybackCapability,cinematicPlaybackPath,localPorts,requestLocalJson} from './local-ports.mjs';

const officialRequestId='request.official.'+'4'.repeat(64);
const sequenceId='request.official.'+'3'.repeat(64);
const taskId='workflow.task.'+sha(canonical([officialRequestId,playbackKey]));
const resultRef='binari/cinematics/sequences/'+sequenceId+'/timeline.json';
const playback={durationFrames:80,speedCurve:[{frame:0,rate:1},{frame:79,rate:0.2}],
 cameraCurve:[{frame:0,zoom:1.1,x:0.37,y:0.59},{frame:38,zoom:2.19,x:1,y:0}]};
const input={sequenceId,expectedRevision:0,playback};
const payload=canonical({schemaVersion:playbackSchema,projectId:'binari',...input});
function setup(t,override,type=playbackType,schema=playbackSchema){
 const key=manifestMutationScopes.find(s=>s.taskType===type).taskKey;
 const taskId='workflow.task.'+sha(canonical([officialRequestId,key]));
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cinematic-playback-stage-')));
 const dbPath=join(dir,'db.sqlite');writeFileSync(dbPath,'',{mode:0o600});
 const db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,updated_at,reason);
  CREATE TABLE workflow_tasks(task_id,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count);`);
 const principal=override?canonical({schemaVersion:schema,projectId:'binari',...override}):payload;
 db.prepare("INSERT INTO workflow_runs VALUES(?,?,?,?,?,?,1,'planned',1,NULL)").run(officialRequestId,'binari',type,schema,principal,sha(principal));
 db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,NULL,'pending',0)").run(taskId,officialRequestId,key,
  type,'file',canonical(override??input));
 const state=()=>db.prepare('SELECT status,result_ref,updated_at,retry_count FROM workflow_tasks WHERE task_id=?').get(taskId);
 return {db,dbPath,state,officialRequestId,taskId};
}
const cap={enabled:true,schemaVersion:cinematicPlaybackCapability};
async function withHttp(t,drive){
 const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const packet=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
  const {status,body,destroy}=await drive(req,packet);
  if(destroy){res.destroy();return;}
  res.writeHead(status??200,{'Content-Type':'application/json'}).end(JSON.stringify(body));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 return localPorts({transport:o=>{assert.equal(o.port,8030);return requestLocalJson({...o,port:server.address().port});}});
}
test('metadata-only resident uses exact claim and endpoint with no PNG or encoder work',async t=>{
 const f=setup(t),calls=[];
 const pds=await withHttp(t,async(req,packet)=>{
  assert.equal(req.url,cinematicPlaybackPath);
  calls.push(req.method);
  if(req.method==='GET')return {body:cap};
  assert.equal(f.state().status,'running');
  assert.deepEqual(packet,{claim:{taskId,officialRequestId,projectId:'binari',payloadSha256:sha(payload),claimStamp:f.state().updated_at}});
  return {body:{ok:true,resultRef}};
 });
 assert.equal((await pollOnce({...f,pds})).state,'completed');
 assert.equal(f.state().status,'completed');assert.equal(f.state().result_ref,resultRef);
 assert.equal((await executeOnce({...f,pds,operation:playbackType})).state,'not_claimable');
 assert.deepEqual(calls,['GET','POST','GET']);
 assert.equal(parseArgs(['--execute','--db',f.dbPath,'--official-request-id',officialRequestId,'--task-id',taskId,'--operation',playbackType]).operation,playbackType);
});
test('revision conflict is terminal, consumes no upload and never overwrites a newer edit',async t=>{
 const f=setup(t);let posts=0;
 const pds=await withHttp(t,async(req,packet)=>{
  if(!packet)return {body:cap};
  posts++;return {status:409,body:{error:'WORKFLOW_CINEMATIC_PLAYBACK_CONFLICT'}};
 });
 assert.equal((await pollOnce({...f,pds})).code,'CINEMATIC_PLAYBACK_REVISION_CONFLICT');
 assert.equal(f.state().status,'failed');assert.equal(f.state().retry_count,3);assert.equal(f.state().result_ref,null);
 f.db.prepare('UPDATE workflow_tasks SET updated_at=1').run();
 assert.equal((await pollOnce({...f,pds})).state,'idle');assert.equal(posts,1);
});
test('same-claim retry can acknowledge already-written metadata; unknown timeout stays fenced',async t=>{
 for(const works of [true,false]){
  const f=setup(t),posts=[];
  const pds=await withHttp(t,async(_req,packet)=>{
   if(!packet)return {body:cap};
   posts.push(packet);
   if(!works||posts.length===1)return {destroy:true};
   return {body:{ok:true,resultRef}};
  });
  const result=await pollOnce({...f,pds});
  assert.equal(result.state,works?'completed':'requires_reconciliation');
  assert.equal(f.state().status,works?'completed':'running');
  assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);
  assert.equal((await pollOnce({...f,pds})).state,'idle');
 }
});
test('bad expected revision, source ID, unbounded camera or stale claim never post or claim completion',async t=>{
 for(const bad of [{...input,expectedRevision:-1},{...input,sequenceId:sequenceId+'\n'},{...input,sequenceId:officialRequestId},
  {...input,playback:{...playback,cameraCurve:[{frame:0,zoom:4,x:0.5,y:0.5}]}}]){
  const f=setup(t,bad);
  const pds={cinematicPlaybackReady:async()=>true,updateCinematicPlayback:async()=>assert.fail('must not POST malformed request')};
  assert.equal((await pollOnce({...f,pds})).state,'blocked');assert.equal(f.state().status,'pending');
 }
 const f=setup(t);
 const pds={cinematicPlaybackReady:async()=>true,updateCinematicPlayback:async()=>{
  f.db.prepare("UPDATE workflow_runs SET reason='withdrawn'").run();
  return {ok:true,resultRef};
 }};
 assert.equal((await pollOnce({...f,pds})).state,'requires_reconciliation');assert.equal(f.state().result_ref,null);
});


test('archive checkboxes scope each claim, skip GPU and old delete routes, never send unchecked content',async t=>{
 const rows=[
  [cinematicRemoveType,'ngs.cinematic-sequences-remove.v1',{sequenceIds:[sequenceId]},'/v1/cinematics/ownership/workflow-sequence-remove','workflow.cinematic-sequence-remove.v1','binari/cinematics/sequence-archive.json'],
  [propMotionRemoveType,'ngs.prop-animation-remove.v1',{propId:'candle',source:{revision:1,sha256:'a'.repeat(64)},motionIds:['flare.v1']},'/v1/props/ownership/workflow-animation-remove','workflow.prop-animation-remove.v1','prop.package.'+'b'.repeat(64)],
 ];
 for(const [type,schema,input,path,cap,resultRef] of rows){
  const f=setup(t,input,type,schema),calls=[];
  const pds=await withHttp(t,async(req,packet)=>{
   assert.equal(req.url,path);calls.push(req.method);
   if(!packet)return {body:{enabled:true,schemaVersion:cap}};
   assert.deepEqual(Object.keys(packet),['claim']);
   assert.equal(packet.claim.taskId,f.taskId);
   assert.equal(packet.claim.payloadSha256,sha(canonical({schemaVersion:schema,projectId:'binari',...input})));
   return {body:{ok:true,resultRef}};
  });
  assert.equal((await pollOnce({...f,pds})).state,'completed');
  assert.equal(f.state().result_ref,resultRef);
  assert.deepEqual(calls,['GET','POST']);
 }
});
test('duplicate/empty selections and stale prop revisions cannot be claimed',async t=>{
 const pds={archiveCapability:async()=>true,archiveExactSelection:async()=>assert.fail('unexpected update')};
 for(const input of [{sequenceIds:[]},{sequenceIds:[sequenceId,sequenceId]},{sequenceIds:[officialRequestId]}]){
  const f=setup(t,input,cinematicRemoveType,'ngs.cinematic-sequences-remove.v1');
  assert.equal((await pollOnce({...f,pds})).state,'blocked');assert.equal(f.state().status,'pending');
 }
 const f=setup(t,{propId:'candle',source:{revision:0,sha256:'a'.repeat(64)},motionIds:['flare']},propMotionRemoveType,'ngs.prop-animation-remove.v1');
 assert.equal((await pollOnce({...f,pds})).state,'blocked');assert.equal(f.state().status,'pending');
});

test('file.update binds the complete metadata from the request and normally fails on missing response',async t=>{
 const {fileUpdateType,fileUpdateSchema,fileUpdatePds,mapUpdateRoot,fileUpdateRef}=await import('./file-update-envelope.mjs');
 const region={id:'start',name:'Start',description:'Entry',backgroundId:'background.'+'a'.repeat(64),imageSha256:'b'.repeat(64)};
 const input={target:{root:mapUpdateRoot,path:sequenceId,kind:'metadata'},expected:{revision:2,officialRequestId:'request.official.'+'6'.repeat(64)},
  content:{title:'A map',startRegionId:'start',startPoint:{x:500,y:827},regions:[region],connections:[],colliders:[],
   decorations:[{id:'lantern',regionId:'start',prop:{propId:'lantern',revision:3,sha256:'7'.repeat(64)},
    anchor:{x:505,y:600},scale:100,visibility:'both',imageScalePercent:20}]}};
 for(const outcome of ['completed','failed','conflict']){
  const f=setup(t,input,fileUpdateType,fileUpdateSchema),calls=[];
  const pds=await withHttp(t,async(req,packet)=>{
   assert.equal(req.url,fileUpdatePds);calls.push(req.method);
   if(!packet)return {body:{enabled:true,schemaVersion:'workflow.file-update.v1'}};
   assert.deepEqual(Object.keys(packet),['claim']);
   assert.equal(packet.claim.payloadSha256,sha(canonical({schemaVersion:fileUpdateSchema,projectId:'binari',...input})));
   if(outcome==='failed')return {destroy:true};
   if(outcome==='conflict')return {status:409,body:{error:'FILE_UPDATE_REVISION_CONFLICT'}};
   return {body:{ok:true,resultRef:fileUpdateRef(input)}};
  });
  const status=await pollOnce({...f,pds});
  assert.equal(status.state,outcome==='conflict'?'failed':outcome);
  assert.deepEqual(calls,['GET','POST']);
  assert.equal(f.state().result_ref,outcome==='completed'?fileUpdateRef(input):null);
  if(outcome==='conflict')assert.equal(f.state().retry_count,3);
 }
});

test('generic file.update pins a mixed assembly revision including portal conditions and spirit manifestation',async t=>{
 const {fileUpdateType,fileUpdateSchema,fileUpdatePds,assemblyUpdateRoot,fileUpdateRef,validFileUpdate}=await import('./file-update-envelope.mjs');
 const puzzle={id:'ritual-well-water',type:'binari.ritual-well-water-demo',
  layout:{altar:{regionId:'start',x:40,y:50},well:{regionId:'start',x:60,y:50}},
  attachments:{bowl:{x:0,y:1},lid:{x:2,y:3}},
  bindings:Object.fromEntries(['table','bowl','well','lid'].map(k=>[k,{propId:k,revision:1,sha256:'a'.repeat(64),...(k==='bowl'?{imageScalePercent:20}:{})}])),
  portalConditions:[{portalId:'walk-to-well',propRole:'bowl',requiredState:'carried-filled'}]};
 const spirit={id:'spirit-reveal',type:'binari.ritual-spirit-manifestation',
  layout:{spirit:{regionId:'start',x:10,y:90}},attachments:{},
  bindings:{spirit:{propId:'spirit',revision:4,sha256:'b'.repeat(64),imageScalePercent:20}},scale:{spirit:300}};
 const input={target:{root:assemblyUpdateRoot,path:sequenceId,kind:'metadata'},expected:{revision:2,officialRequestId:'request.official.'+'6'.repeat(64)},
  content:{title:'Gated assembly',mapId:'request.official.'+'7'.repeat(64),puzzles:[puzzle,spirit]}};
 const envelope={schemaVersion:fileUpdateSchema,projectId:'binari',...input};
 assert.equal(validFileUpdate(envelope),true);
 for(const portalConditions of [[...puzzle.portalConditions,...puzzle.portalConditions],
   [{...puzzle.portalConditions[0],propRole:'lid'}],[{...puzzle.portalConditions[0],requiredState:'unknown'}],
   Array.from({length:17},(_,i)=>({...puzzle.portalConditions[0],portalId:'walk-'+i}))]){
  assert.equal(validFileUpdate({...envelope,content:{...input.content,puzzles:[{...puzzle,portalConditions}]}}),false);
 }
 const {scale:_,...defaultSpirit}=spirit;
 const validSpirit=row=>validFileUpdate({...envelope,content:{...input.content,puzzles:[puzzle,row]}});
 assert.equal(validSpirit(defaultSpirit),true);
 for(const row of [{...spirit,scale:{spirit:301}},{...spirit,portalConditions:[]},
   {...spirit,layout:{spirit:{...spirit.layout.spirit,x:9}}},{...spirit,attachments:{spirit:{x:0,y:0}}},
   {...spirit,bindings:{spirit:{...spirit.bindings.spirit,revision:0}}},
   {...spirit,bindings:{spirit:{...spirit.bindings.spirit,imageScalePercent:25}}},{...spirit,id:puzzle.id}]){
  assert.equal(validSpirit(row),false);
 }
 const f=setup(t,input,fileUpdateType,fileUpdateSchema),calls=[];
 const pds=await withHttp(t,async(req,packet)=>{
  assert.equal(req.url,fileUpdatePds);calls.push(req.method);
  if(!packet)return {body:{enabled:true,schemaVersion:'workflow.file-update.v1'}};
  assert.deepEqual(Object.keys(packet),['claim']);
  assert.equal(packet.claim.payloadSha256,sha(canonical(envelope)));
  return {body:{ok:true,resultRef:fileUpdateRef(input)}};
 });
 assert.equal((await pollOnce({...f,pds})).state,'completed');
 assert.deepEqual(calls,['GET','POST']);
 assert.equal(f.state().result_ref,'binari/assemblies/'+sequenceId+'/3.json');
});

test('file.update claims title metadata with an optional click effect and hands off the exact digest',async t=>{
 const {fileUpdateType,fileUpdateSchema,fileUpdatePds,fileUpdateRef,validFileUpdate}=await import('./file-update-envelope.mjs');
 const {titleUpdateRoot}=await import('./title-contract.mjs');
 const pin={id:'request.official.'+'b'.repeat(64),sha256:'c'.repeat(64)};
 const type={mode:'text',fontSize:22,color:'#ffffff',letterSpacing:0,alignment:'center'};
 const layout={leftRatio:.1,topRatio:.1,logoWidthRatio:.4,buttonWidthRatio:.2,maxLogoWidth:390,fallbackLogoHeight:80,minButtonWidth:100,
  maxButtonWidth:190,buttonHeightRatio:.4,buttonSpacing:8,logoSpacing:15,leftSafePadding:0,topSafePadding:0,bottomSafePadding:0,
  revealRisePixels:10,replayWidth:100,replayHeight:30,replayBottom:10};
 const input={target:{root:titleUpdateRoot,path:sequenceId,kind:'metadata'},expected:{revision:1,officialRequestId:sequenceId},
  content:{schemaVersion:'ngs.title-meta.v1',displayName:'Title',logo:null,titleTypography:type,bgm:null,layout,
   background:{sequence:pin,fit:'cover',entryFit:'contain',entryFitSeconds:3,entryFitCurve:'smooth',loopMode:'pingpong',framePercent:30,loopSpeed:1,fadeSeconds:3},
   opening:{fadeSeconds:5,hudRevealSeconds:1,fadeCurve:'smooth',hudRevealCurve:'smooth'},
   closing:{hudHideSeconds:1,hudHideCurve:'smooth',fadeCurve:'smooth',replayText:'Replay'},
   buttons:[{action:'enter',text:'Enter',asset:null,typography:type,sound:{asset:pin,volume:.72}}]}};
 const payload={schemaVersion:fileUpdateSchema,projectId:'binari',...input};
 assert.equal(validFileUpdate(payload),true);
 const f=setup(t,input,fileUpdateType,fileUpdateSchema),calls=[];
 const pds=await withHttp(t,async(req,packet)=>{
  assert.equal(req.url,fileUpdatePds);calls.push(req.method);
  if(!packet)return {body:{enabled:true,schemaVersion:'workflow.file-update.v1'}};
  assert.equal(packet.claim.payloadSha256,sha(canonical(payload)));
  assert.equal(f.state().status,'running');
  f.db.prepare("UPDATE workflow_tasks SET status='completed',result_ref=? WHERE task_id=?").run(fileUpdateRef(input),f.taskId);
  return {body:{ok:true,resultRef:fileUpdateRef(input)}};
 });
 assert.equal((await pollOnce({...f,pds})).state,'completed');
 assert.deepEqual(calls,['GET','POST']);
 assert.equal(f.state().result_ref,fileUpdateRef(input));
});

test('the file lane cannot claim SpriteSheet edits; the postprocess lane can',async t=>{
 const {fileUpdateType,fileUpdateSchema,spriteUpdateRoot,fileUpdateRef}=await import('./file-update-envelope.mjs');
 const {runSpriteEdit}=await import('../postprocess/npc-spritesheet-postprocess.mjs');
 const input={target:{root:spriteUpdateRoot,kind:'spritesheet',path:'npc.fixture/spritesheets/'+sequenceId+'/ne/pixel/frames/pixel-3.png'},
  expected:{revision:1,officialRequestId:sequenceId},content:{sha256:'7'.repeat(64),x:3,y:-3}};
 const f=setup(t,input,fileUpdateType,fileUpdateSchema),pds={updateExactMetadata:async(claim,payload)=>{
  assert.deepEqual(payload,input);
  assert.equal(claim.payloadSha256,sha(canonical({schemaVersion:fileUpdateSchema,projectId:'binari',...input})));
  return {ok:true,resultRef:fileUpdateRef(input)};
 }};
 const row=f.db.prepare('SELECT task_id,official_request_id FROM workflow_tasks').get();
 const opts={dbPath:f.dbPath,taskId:row.task_id,officialRequestId:row.official_request_id,pds};
 assert.equal((await runPlaybackFromPath({...opts,operation:fileUpdateType})).state,'not_claimable');
 f.db.exec("UPDATE workflow_tasks SET worker_type='postprocess'");
 assert.equal((await runSpriteEdit(opts)).state,'completed');
 assert.equal(f.state().result_ref,fileUpdateRef(input));
});

test('SpriteSheet Apply independently claims and completes position, reorder, then deletion',async t=>{
 const {fileUpdateType,fileUpdateSchema,spriteUpdateRoot,fileUpdateRef,spriteEditStages,spriteEditPrivateRef,validFileUpdate}=await import('./file-update-envelope.mjs');
 const {nextSpriteEdit,runSpriteEdit,spriteEditPorts}=await import('../postprocess/npc-spritesheet-postprocess.mjs');
 const images=Array.from({length:4},(_,i)=>{
  const png=Buffer.alloc(60,i);
  Buffer.from('89504e470d0a1a0a','hex').copy(png);
  png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(20,16);png.writeUInt32BE(30,20);
  png[24]=8;png[25]=6;return png;
 });
 const input={target:{root:spriteUpdateRoot,kind:'spritesheet',path:'npc.fixture/spritesheets/'+sequenceId+'/ne/pixel/frames'},
  expected:{revision:1,officialRequestId:sequenceId},content:{basis:images.map(sha),frames:[{index:2,x:0,y:-2},{index:1,x:0,y:0},{index:0,x:3,y:0}]}};
 const envelope={schemaVersion:fileUpdateSchema,projectId:'binari',...input};
 assert.equal(validFileUpdate(envelope),true);
 assert.equal(validFileUpdate({...envelope,content:{...input.content,frames:[{index:0,x:0,y:0},{index:0,x:1,y:0}]}}),false);
 assert.equal(validFileUpdate({...envelope,content:{...input.content,frames:[]}}),false);
 assert.equal(validFileUpdate({...envelope,content:{...input.content,frames:[{index:4,x:0,y:0}]}}),false);
 assert.equal(validFileUpdate({...envelope,target:{...input.target,path:input.target.path+'/pixel-3.png'}}),false);
 const f=setup(t,input,fileUpdateType,fileUpdateSchema),ids=spriteEditStages.map(({key})=>'workflow.task.'+sha(canonical([officialRequestId,key])));
 f.db.exec('DELETE FROM workflow_tasks');
 spriteEditStages.forEach(({key},i)=>f.db.prepare("INSERT INTO workflow_tasks VALUES(?,?,?,?,?,?,NULL,2,?,'pending',0)")
  .run(ids[i],officialRequestId,key,fileUpdateType,'postprocess',canonical(input),ids[i-1]??null));
 const calls=[],outputs=[];
 const pds=spriteEditPorts({
  translate:async(raw,{x,y})=>{
   const output=Buffer.concat([raw,Buffer.from([x,y])]);outputs.push(output);return output;
  },
  fetchLocal:async({path,body,method})=>{
   assert.equal(method,'POST');const stage=ids.indexOf(body.claim.taskId);
   assert.equal(body.claim.payloadSha256,sha(canonical(envelope)));
   assert.equal(f.db.prepare('SELECT status FROM workflow_tasks WHERE task_id=?').get(ids[stage]).status,'running');
   calls.push([stage,path.split('/').at(-1),body.index]);
   if(path.endsWith('/read'))return {width:20,height:30};
   if(path.endsWith('/asset'))return images[body.index];
   if(stage===0)assert.deepEqual(body.artifact,{frames:[0,2].map((index,i)=>({index,sha256:sha(outputs[i]),bytes:outputs[i].length,base64:outputs[i].toString('base64')}))});
   else assert.deepEqual(Object.keys(body),['claim']);
   return {ok:true,resultRef:stage===2?fileUpdateRef(input):spriteEditPrivateRef(officialRequestId,spriteEditStages[stage].stage)};
  }
 });
 assert.equal((await runSpriteEdit({dbPath:f.dbPath,officialRequestId,taskId:ids[2],spriteEditStage:'delete-renumber',pds})).state,'not_claimable');
 for(const [i,{stage}] of spriteEditStages.entries()){
  const next=nextSpriteEdit(f.dbPath);assert.deepEqual(next,{taskId:ids[i],officialRequestId,spriteEditStage:stage});
  assert.equal((await runSpriteEdit({dbPath:f.dbPath,...next,pds})).state,'completed');
 }
 assert.equal(nextSpriteEdit(f.dbPath),null);
 assert.deepEqual(calls,[[0,'read',undefined],[0,'asset',0],[0,'asset',2],[0,'workflow-file-update',undefined],
  [1,'workflow-file-update',undefined],[2,'workflow-file-update',undefined]]);
});

test('SpriteSheet reorder-only skips all image work and stale basis cannot be published',async()=>{
 const {spriteEditPorts}=await import('../postprocess/npc-spritesheet-postprocess.mjs');
 const target={path:'npc.fixture/spritesheets/'+sequenceId+'/ne/pixel/frames'};
 const request={target,content:{basis:['7'.repeat(64),'8'.repeat(64)],frames:[{index:1,x:0,y:0}]}};
 const calls=[];
 const pds=spriteEditPorts({translate:async()=>assert.fail('unexpected image translation'),fetchLocal:async({path,body})=>{
  calls.push(path.split('/').at(-1));
  if(path.endsWith('/read'))return {width:20,height:30};
  if(path.endsWith('/asset'))return Buffer.from('stale');
  assert.deepEqual(body,{claim:{},artifact:{frames:[]}});return {ok:true};
 }});
 await pds.updateExactMetadata({},request,undefined,'position');
 await assert.rejects(pds.updateExactMetadata({}, {...request,content:{...request.content,frames:[{index:0,x:1,y:0}]}},undefined,'position'),/SOURCE_CHANGED/);
 assert.deepEqual(calls,['read','workflow-file-update','read','asset']);
});

test('scene prop placement image is an optional exact PNG release pin',()=>{
 const state='state-11111111-1111-4111-8111-111111111111';
 const placement={propId:'folded-cloth',revision:2,sha256:'d'.repeat(64),imageSha256:'f'.repeat(64)};
 const payload={schemaVersion:'ngs.file-update.v1',projectId:'binari',
  target:{root:'canonical-files/binari/assemblies',path:'new',kind:'scene-graph'},
  expected:{revision:0,officialRequestId:null},content:{title:'장터',initialMainStateId:state,
   mainStates:[{id:state,title:'시작',x:10,y:15,entryStateId:null,exitStateId:null,subStates:[],subTransitions:[]}],
   mainTransitions:[],references:[],storyId:officialRequestId,dialogueBindings:[],actorBindings:[],mapBindings:[],
   mapObjects:{props:[{id:'prop-'+'0'.repeat(32),propDocumentId:sequenceId,backgroundId:'background.layers.'+'a'.repeat(64),
    title:'속싸개',x:100,y:500,behavior:'inspect',images:{placement}}],zones:[],events:[]}
  }};
 assert.deepEqual(JSON.parse(validateFileUpdate(payload)),payload);
 const legacy=structuredClone(payload);
 legacy.content.mapObjects.props[0].images={start:placement,detail:placement,complete:placement};
 assert.equal(validFileUpdate(legacy),true);
 for(const images of [{placement:{...placement,mediaRole:'detail'}},{placement:{...placement,revision:1.5}},
  {placement:{...placement,imageSha256:'missing'}},{placement:null},{world:placement}]){
  const malformed=structuredClone(payload);
  malformed.content.mapObjects.props[0].images=images;
  assert.equal(validFileUpdate(malformed),false);
 }
});
