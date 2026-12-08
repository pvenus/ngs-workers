import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from '../image/vendor/planner-f24d23a/envelope.mjs';
import {exact} from '../image/vendor/planner-f24d23a/planner.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,
 markWorkflowTaskFailed,nextWorkflowTaskFromPath} from '../animation/workflow-ready.mjs';
import {saveReservationClearSql,retrySqliteBusy} from '../animation/sqlite-busy-retry.mjs';
import {need,official,hex,spriteDirections} from '../image/npc-spritesheet-checkpoint.mjs';

const route='/v1/npcs/ownership/workflow-spritesheet-upscale';
const taskType='npc.animation.spritesheet.upscale', taskKey='npc_spritesheet_upscale';
const schema='ngs.npc-animation-spritesheet-upscale';
const capabilitySchema='workflow.npc-spritesheet-upscale-write';
const fields=['schemaVersion','projectId','npcId','name','sourceItemId','direction','sourceVariant','sourceFrameSha256'];
const taskIdFor=oid=>'workflow.task.'+sha(canonical([oid,taskKey]));
const valid=p=>exact(p,fields)&&p.schemaVersion===schema&&p.projectId==='binari'&&
 typeof p.npcId==='string'&&/^(?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u.test(p.npcId)&&
 typeof p.name==='string'&&p.name.length>=1&&p.name.length<=90&&p.name.trim()===p.name&&
 typeof p.sourceItemId==='string'&&official.test(p.sourceItemId)&&spriteDirections.includes(p.direction)&&p.sourceVariant==='quarter'&&
 Array.isArray(p.sourceFrameSha256)&&p.sourceFrameSha256.length===16&&p.sourceFrameSha256.every(hash=>typeof hash==='string'&&hex.test(hash));
const signature=Buffer.from('89504e470d0a1a0a0000000d49484452','hex');
const end=Buffer.from('0000000049454e44ae426082','hex');
const maxFrame=5*1024*1024;
const isPng=(bytes,px)=>Buffer.isBuffer(bytes)&&bytes.length>=57&&bytes.length<=maxFrame&&
 bytes.subarray(0,16).equals(signature)&&bytes.subarray(-12).equals(end)&&
 bytes.readUInt32BE(16)===px&&bytes.readUInt32BE(20)===px&&bytes[24]===8&&bytes[25]===6;
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}
}
export function createNpcSpriteUpscale({call}){
 return {
  async ready(signal){
   try {const capability=await call(route,{signal,timeout:5000,maxJsonBytes:2048});return capability?.enabled===true&&capability.schemaVersion===capabilitySchema;}
   catch(error){signal?.throwIfAborted();return false;}
  },
  next:dbPath=>nextWorkflowTaskFromPath(dbPath,{workerType:'upscale',taskType,taskKey,predecessorKey:null}),
  async run({dbPath,taskId,officialRequestId,renderNpc,signal}){
   need(typeof officialRequestId==='string'&&official.test(officialRequestId)&&taskId===taskIdFor(officialRequestId));
   assertDatabasePath(dbPath);
   const db=new DatabaseSync(dbPath);let claim,sent=false;
   try{
    db.exec('PRAGMA busy_timeout=5000');protectSchema(db);
    if(signal?.aborted)return {state:'stale',taskId};
    const input=await retrySqliteBusy(()=>tx(db,()=>{
     const row=db.prepare(`SELECT r.payload,r.payload_sha256,t.task_input,t.updated_at FROM workflow_runs r
       JOIN workflow_tasks t USING(official_request_id)
       WHERE r.official_request_id=? AND r.state='planned' AND r.reason IS NULL AND r.project_id='binari'
       AND r.request_type=? AND r.schema_version=? AND t.task_id=? AND t.task_key=? AND t.task_type=?
       AND t.worker_type='upscale' AND t.depends_on_task_id IS NULL AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`)
      .get(officialRequestId,taskType,schema,taskId,taskKey,taskType);
     if(!row)return null;
     const payload=JSON.parse(row.payload);
     need(valid(payload)&&payload.sourceItemId!==officialRequestId&&row.task_input===row.payload&&
      canonical(payload)===row.payload&&sha(row.payload)===row.payload_sha256);
     const claimStamp=Math.max(Date.now(),row.updated_at+1);
     need(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
       WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
      .run(claimStamp,taskId,officialRequestId,row.updated_at).changes===1);
     claim={officialRequestId,taskId,claimStamp,projectId:'binari',payloadSha256:row.payload_sha256};
     return payload;
    }),taskId);
    if(!input)return {state:'stale',taskId};
    const {manifestSha256,frames:manifest,...echo}=await call(route+'/read',{signal,body:{claim},maxJsonBytes:8192});
    need(canonical(echo)===canonical(input)&&typeof manifestSha256==='string'&&hex.test(manifestSha256)&&
     Array.isArray(manifest)&&manifest.length===16&&manifest.every((row,i)=>exact(row,['index','bytes','width','height','sha256'])&&
      row.index===i&&row.sha256===input.sourceFrameSha256[i]&&row.width===512&&row.height===512&&
      Number.isSafeInteger(row.bytes)&&row.bytes>=57&&row.bytes<=maxFrame),'NPC_SPRITESHEET_UPSCALE_SOURCE_INVALID');
    const frames=[];
    for(const {index,bytes:count,sha256} of manifest){
     signal?.throwIfAborted();
     const bytes=await call(route+'/asset',{signal,body:{claim,manifestSha256,index},binary:true,maxBinaryBytes:maxFrame});
     need(isPng(bytes,512)&&bytes.length===count&&sha(bytes)===sha256,'NPC_SPRITESHEET_UPSCALE_SOURCE_CHANGED');
     frames.push(bytes);
    }
    signal?.throwIfAborted();
    const outputs=await renderNpc({frames,width:512,height:512,outputWidth:1024,outputHeight:1024,signal});
    need(Array.isArray(outputs)&&outputs.length===16&&outputs.every(bytes=>isPng(bytes,1024)),'NPC_SPRITESHEET_UPSCALE_OUTPUT_INVALID');
    const artifact={variant:input.sourceVariant,width:1024,height:1024,columns:4,rows:4,frameCount:16,
     sourceWidth:2048,sourceHeight:2048,upscaleFactor:2,
     frames:outputs.map(bytes=>({base64:bytes.toString('base64'),bytes:bytes.length,sha256:sha(bytes)}))};
    signal?.throwIfAborted();
    sent=true;
    const result=await call(route,{signal,body:{claim,manifestSha256,artifact},timeout:180000,maxJsonBytes:4096});
    const resultRef=['binari/npcs',input.npcId,'spritesheets',officialRequestId,input.direction,input.sourceVariant,'metadata.json'].join('/');
    need(exact(result,['ok','resultRef'])&&result.ok===true&&result.resultRef===resultRef,'NPC_SPRITESHEET_UPSCALE_PUBLICATION_UNCONFIRMED');
    need(await retrySqliteBusy(()=>db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
      WHERE official_request_id=? AND task_id=? AND worker_type='upscale' AND status='running' AND updated_at=? AND result_ref IS NULL
      AND EXISTS(SELECT 1 FROM workflow_runs r WHERE r.official_request_id=workflow_tasks.official_request_id AND r.state='planned' AND r.reason IS NULL AND r.payload_sha256=?)`)
      .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),officialRequestId,taskId,claim.claimStamp,claim.payloadSha256).changes===1,taskId),
     'NPC_SPRITESHEET_UPSCALE_PUBLICATION_UNCONFIRMED');
    return {state:'completed',taskId,resultRef};
   }catch(error){
    const code=error?.message?.startsWith('NPC_SPRITESHEET_')?error.message:'NPC_SPRITESHEET_UPSCALE_FAILED';
    if(error?.rendererJoined===false)return {state:'requires_reconciliation',rendererStop:'unknown',taskId,code};
    if(sent)return {state:'requires_reconciliation',taskId,code:'NPC_SPRITESHEET_UPSCALE_PUBLICATION_UNCONFIRMED'};
    if(claim&&await retrySqliteBusy(()=>markWorkflowTaskFailed(db,{...claim,workerType:'upscale',error}),taskId))
     return {state:'failed',taskId,code};
    return {state:'stale',taskId,code};
   }finally{db.close();}
  }
 };
}
