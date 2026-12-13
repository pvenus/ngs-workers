import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {crc32,deflateSync} from 'node:zlib';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {cutoutNpcDesign} from './npc-direct-image.mjs';
import {imageTick,parseImageArgs} from './image-runner.mjs';
import {localPorts,npcDirectDesignPath} from './local-ports.mjs';
import {npcDirectDesignKey,npcDirectDesignOperation,npcDirectDesignSchema,nextNpcDirectDesignFromPath,validNpcDirectDesignInput} from './npc-direct-design-worker.mjs';

const u32=n=>{const out=Buffer.alloc(4);out.writeUInt32BE(n);return out;};
const chunk=(type,data)=>{
 const payload=Buffer.concat([Buffer.from(type),data]);
 return Buffer.concat([u32(data.length),payload,u32(crc32(payload))]);
};
function fixturePng(color=2,subject=true){
 const side=96,channels=color===6?4:3,data=Buffer.alloc((channels*side+1)*side);
 for(let y=0;y<side;y++)for(let x=0;x<side;x++){
  const i=y*(channels*side+1)+x*channels+1;
  const foreground=subject&&x>=24&&x<72&&y>=16&&y<80;
  if(foreground){data[i]=170;data[i+1]=40;data[i+2]=80;if(channels===4)data[i+3]=255;}
  else data[i+1]=255;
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
const ffmpeg='/opt/homebrew/bin/ffmpeg';
test('native green matte preserves original bytes, padding and a populated visible silhouette',
 {skip:!existsSync(ffmpeg)},async()=>{
 const before=Buffer.from(original);const output=await cutoutNpcDesign(original,{ffmpeg});
 assert.deepEqual(original,before);
 const pixels=execFileSync(ffmpeg,['-nostdin','-v','error','-threads','1','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:output});
 assert.equal(pixels[3],0);
 assert.equal(pixels[(48*96+48)*4+3],255);
 assert.equal(output[25],6);
 await assert.rejects(cutoutNpcDesign(fixturePng(2,false),{ffmpeg}),/NPC_DESIGN_CUTOUT_NOT_ISOLATED/);
});

const id='request.official.'+'1'.repeat(64),taskId='workflow.task.'+sha(canonical([id,npcDirectDesignKey]));
const owner='npc.design-'+id.slice(17),sourceId='cutout-'+'2'.repeat(64),master={document:{projectId:'ProjectBS',hierarchy:{archivedCategoryIds:[]},
 sections:[{id:'expression',fields:[{id:'visualStyle',value:'A single ink character'},{id:'visualProhibitions',value:'No border'}]}]}};
function dbFixture(t,input){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'ngs-npc-direct-test-'))),dbPath=join(root,'workflow.sqlite');
 writeFileSync(dbPath,'',{mode:0o600});
 const db=new DatabaseSync(dbPath);
 t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
 db.exec(`CREATE TABLE workflow_runs(official_request_id PRIMARY KEY,project_id,request_type,schema_version,payload,payload_sha256,registered_at,state,reason);
 CREATE TABLE workflow_tasks(task_id PRIMARY KEY,official_request_id,task_key,task_type,worker_type,task_input,result_ref,updated_at,depends_on_task_id,status,retry_count);`);
 const p=canonical({schemaVersion:npcDirectDesignSchema,projectId:'binari',...input});
 db.prepare('INSERT INTO workflow_runs VALUES (?,?,?,?,?,?,1,?,NULL)').run(id,'binari',npcDirectDesignOperation,npcDirectDesignSchema,p,sha(p),'planned');
 db.prepare('INSERT INTO workflow_tasks VALUES (?,?,?,?,?,?,NULL,1,NULL,?,0)').run(taskId,id,npcDirectDesignKey,npcDirectDesignOperation,'image',canonical(input),'pending');
 return {dbPath,db};
}
for(const kind of ['original','variant','portrait'])
test('dispatches and publishes exact NPC '+kind+' with no planning task',async t=>{
 const input={kind,intent:'등을 보인 서진',...(kind!=='original'?{npcId:owner,source:{id:sourceId,sha256:sha(reference)}}:{})};
 const f=dbFixture(t,input),npcRoot='binari/npcs/'+owner+'/',resultRef=kind==='portrait'?
  npcRoot+'assets/portraits/design-'+id.slice(17,57)+'/image.png':npcRoot+'design/metadata.json';
 assert.deepEqual({...nextNpcDirectDesignFromPath(f.dbPath)},{taskId,officialRequestId:id});
 const settings=parseImageArgs(['--execute','--db',f.dbPath,'--official-request-id',id,'--task-id',taskId,'--operation',npcDirectDesignOperation]);
 const order=[];
 const pds={readNpcDirectDesign:async c=>{
  order.push('read');assert.equal(c.officialRequestId,id);
  return {kind,intent:input.intent,npcId:owner,source:input.source?{...input.source,base64:reference.toString('base64')}:null};
 },readCinematicConcept:async()=>{order.push('master');return master;},publishNpcDirectDesign:async(c,a)=>{
  order.push('publish');
  assert.deepEqual(a.image,{sha256:sha(kind==='original'?original:transparent),base64:(kind==='original'?original:transparent).toString('base64')});
  if(kind==='original')assert.equal(a.cutout.sha256,sha(transparent));else assert.equal(a.cutout,undefined);
  // PDS owns the canonical publication and records completion before ACK.
  f.db.prepare("UPDATE workflow_tasks SET status='completed', result_ref=? WHERE task_id=?").run(resultRef,taskId);
  if(kind==='portrait')throw Error('fixture drops acknowledgment after PDS completion');
  return {ok:true,resultRef};
 },reconcileNpcDirectDesign:async()=>assert.fail('exact completed ledger row avoids unnecessary reconcile')};
 const result=await imageTick({...settings,pds,renderNpcDirectDesign:async data=>{
  order.push('render');assert.equal(data.intent,input.intent);assert.match(data.masterMarkdown,/A single ink character/);
  if(kind==='original'){assert.equal(data.source,undefined);return {original,baseline:transparent};}
  assert.deepEqual(data.source,reference);return {image:transparent};
 }},{check:async()=>({ready:true})});
 assert.deepEqual(result,{state:'completed',taskId,resultRef});
 assert.deepEqual(order,['read','master','render','publish']);
});
test('only cutout and variant asset slots are permitted as derivative sources',()=>{
 const input={kind:'portrait',intent:'옆모습',npcId:owner,source:{id:sourceId,sha256:sha(reference)}};
 assert.equal(validNpcDirectDesignInput(input),true);
 assert.equal(validNpcDirectDesignInput({...input,source:{...input.source,id:'variant-'+'3'.repeat(64)}}),true);
 assert.equal(validNpcDirectDesignInput({...input,source:{...input.source,id:'original'}}),false);
});
test('refuses edited reference bytes before constructing a model request',async t=>{
 const input={kind:'portrait',intent:'옆모습',npcId:owner,source:{id:sourceId,sha256:sha(reference)}},f=dbFixture(t,input);
 const pds={readNpcDirectDesign:async()=>({...input,source:{...input.source,base64:original.toString('base64')}}),readCinematicConcept:async()=>assert.fail(),
  publishNpcDirectDesign:async()=>assert.fail()};
 const r=await imageTick({...f,mode:'execute',operation:npcDirectDesignOperation,officialRequestId:id,taskId,pds,renderNpcDirectDesign:async()=>assert.fail()},
  {check:async()=>({ready:true})});
 assert.equal(r.state,'failed');assert.equal(r.code,'NPC_DESIGN_WORKFLOW_SOURCE_MISMATCH');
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
wire=json.load(sys.stdin);raw=base64.b64decode(wire["raw"]);source=base64.b64decode(wire["source"])
class Fake:
 def generate(self,claim):
  args=claim["providerRequest"]["arguments"]
  assert args["transparent_background"] is False and "#00FF00" in args["prompt"]
  assert "Published master art" in args["prompt"] and "Exact character brief" in args["prompt"]
  paths=args.get("referenced_image_paths",[])
  assert len(paths)==(kind!="original")
  if paths:
   assert Path(paths[0]).read_bytes()==source
  return raw,{**claim,"sha256":hashlib.sha256(raw).hexdigest(),"actualToolOutput":True}
class Pairs:
 @staticmethod
 def reference(raw,identity,folder,source):
  folder.mkdir(exist_ok=True);p=folder/source["assetId"];p.write_bytes(raw)
  return {"references":[{"localPath":str(p)}]}
blocked.npc_direct_design=lambda *_:(Fake(),SimpleNamespace(settled=True))
run.__globals__["bind"]=lambda *_:(blocked,blocked,blocked,Pairs,None,digest,blocked)
for kind in ("original","variant","portrait"):
 data={"kind":kind,"intent":"author direction","masterMarkdown":"ink"}
 if kind!="original":
  sha=hashlib.sha256(source).hexdigest()
  data["reference"]={"assetId":sha+".png","sha256":sha,"base64":wire["source"]}
 result=run(SimpleNamespace(stopped=SimpleNamespace(is_set=lambda:False)),{"mode":"render-npc-direct-design","data":data},"cfg","hash")
 assert result["code"]==0 and base64.b64decode(result["base64"])==raw
`;
 const r=spawnSync('/usr/bin/python3',['-B','-c',py,path],{input:JSON.stringify({raw:original.toString('base64'),source:reference.toString('base64')})});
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
