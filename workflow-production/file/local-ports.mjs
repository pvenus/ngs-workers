import {motionFbxPath} from './motion-fbx-worker.mjs';
import {fileUpdatePds} from './file-update-envelope.mjs';
import {fileDeleteType,cinematicDeleteRoot,backgroundDeleteRoot,mapDeleteRoot,backgroundLayerDeleteRoot,assemblyPropDeleteRoot,assemblyDeleteRoot,actorDeleteRoot,propDocumentDeleteRoot,storyDeleteRoot,characterPlanDeleteRoot,motionPresetDeleteRoot,uiDeleteRoot,titleDeleteRoot,effectDeleteRoot,ttsDeleteRoot,npcAnimationItemDeleteRoot,npcPortraitGroupDeleteRoot,npcDesignVariantDeleteRoot} from './file-delete-envelope.mjs';
import {request} from 'node:http';
import {exactDeleteTarget,workflowDeleteFolder,singleTargetDeleteSchema,conceptDeleteRoot,npcDeleteRoot,audioDeleteRoot,propDeleteRoot,conceptDelete,npcDelete,audioDelete} from './file-delete.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';

export const deletePath='/v1/npcs/ownership/workflow-delete';
export const conceptCategoryPath='/v1/concept/category-workflow';
const markdownStoryPath='/v1/stories/ownership/workflow-story';
export const storageDeletePath='/v1/storage/delete-target';
export const cinematicPlaybackPath='/v1/cinematics/ownership/workflow-playback';
export const cinematicPlaybackCapability='workflow.cinematic-playback-write.v1';
export class PlaybackRevisionConflict extends Error {}
const playbackConflictCode='WORKFLOW_CINEMATIC_PLAYBACK_CONFLICT';
const archiveRoutes=Object.freeze({
 'cinematic.sequences.remove':{path:'/v1/cinematics/ownership/workflow-sequence-remove',schemaVersion:'workflow.cinematic-sequence-remove.v1'},
 'prop.animation.remove':{path:'/v1/props/ownership/workflow-animation-remove',schemaVersion:'workflow.prop-animation-remove.v1'},
});
export const heartbeatPath='/api/service-heartbeat';
export class DeleteDefinitelyRejected extends Error {}
const definitive=new Map([[403,new Set(['WORKFLOW_DELETE_CLAIM_DENIED','WORKFLOW_DELETE_INTERNAL_ONLY'])],[404,new Set(['WORKFLOW_DELETE_DISABLED'])]]);
const conceptDefinitive=new Map([[403,new Set(['CONCEPT_WORKFLOW_CLAIM_DENIED','CONCEPT_WORKFLOW_INTERNAL_ONLY',
 'CONCEPT_REQUIRED_CATEGORY_REMOVAL_DENIED'])],[404,new Set(['CONCEPT_WORKFLOW_DISABLED'])]]);
const storageDefinitive=new Map([[403,new Set(['STORAGE_DELETE_CLAIM_DENIED','STORAGE_DELETE_INTERNAL_ONLY'])],
 [404,new Set(['STORAGE_DELETE_DISABLED'])],[409,new Set(['STORAGE_DELETE_STALE_TARGET'])]]);
const roots=new Map([[conceptDelete,conceptDeleteRoot],[npcDelete,npcDeleteRoot],[audioDelete,audioDeleteRoot]]);
const receiptSchema='workflow.pds-delete-receipt.v1';

export function requestLocalJson({port,path,method,body,deadline,signal,maxReply=65536}){
 return new Promise((resolve,reject)=>{
  const payload=body?Buffer.from(JSON.stringify(body)):null;
  const signals=[AbortSignal.timeout(deadline)];
  if(signal)signals.unshift(signal);
  const fail=()=>reject(Error('FILE_WORKER_LOCAL_TRANSPORT'));
  const req=request({hostname:'127.0.0.1',port,path,method,agent:false,signal:AbortSignal.any(signals),
   headers:{Accept:'application/json',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},resp=>{
   const denial=method==='POST'?(path===deletePath?definitive:path===conceptCategoryPath?conceptDefinitive:path===storageDeletePath?storageDefinitive:null)?.get(resp.statusCode):null;
   const playbackConflict=method==='POST'&&[cinematicPlaybackPath,fileUpdatePds].includes(path)&&resp.statusCode===409;
   if((resp.statusCode!==200&&!denial&&!playbackConflict)||!/^application\/json(?:\s*;|$)/i.test(String(resp.headers['content-type']??''))){resp.destroy();fail();return;}
   let len=0;const chunks=[];
   resp.on('data',part=>{len+=part.length;if(len>maxReply){req.destroy();fail();}else chunks.push(part);});
   resp.on('aborted',fail);resp.on('error',fail);
   resp.on('end',()=>{try{
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    if(playbackConflict){
     if(exact(body,['error'])&&body.error===(path===fileUpdatePds?'FILE_UPDATE_REVISION_CONFLICT':playbackConflictCode))reject(new PlaybackRevisionConflict(body.error));
     else fail();
    }else if(!denial)resolve(body);
    else if(exact(body,['error'])&&denial.has(body.error))reject(new DeleteDefinitelyRejected(body.error));
    else fail();
   }catch{fail();}});
  });
  req.on('error',fail);req.end(payload);
 });
}

export function localPorts({transport=requestLocalJson,singleTarget=false}={}){
 return {
  ...(singleTarget?{deleteContract:singleTargetDeleteSchema}:{}),
  async copyConceptCategory({categoryId},binding){
   return transport({port:8030,path:conceptCategoryPath,method:'POST',body:{claim:{...binding,categoryId}},deadline:120000});
  },
  async publishMarkdown({categoryId,kind},binding){
   if(kind==='story')return transport({port:8030,path:markdownStoryPath,
    method:'POST',body:{claim:binding},deadline:120000});
   return await transport({port:8030,path:conceptCategoryPath,method:'POST',body:{claim:{...binding,categoryId}},deadline:120000});
  },
  async capability(signal,operation,targetRoot){
   if(operation==='concept.category-copy'){
    try{const data=await transport({port:8030,path:conceptCategoryPath,method:'GET',deadline:5000,signal});
     return data.enabled===true&&data.schemaVersion==='workflow.concept-category-write.v1';}
    catch{return false;}
   }
   if(operation==='markdown.revise.publish'){
    const probes=[[conceptCategoryPath,'workflow.concept-category-write.v1'],[markdownStoryPath,'workflow.story.v1']];
    return (await Promise.all(probes.map(async ([path,schemaVersion])=>{
     try{const data=await transport({port:8030,path,method:'GET',deadline:5000,signal});
      return data.enabled===true&&data.schemaVersion===schemaVersion;}
     catch{return false;}
    }))).some(Boolean);
   }
   if(singleTarget){
    if(operation!==undefined&&operation!==fileDeleteType&&!roots.has(operation))return false;
    try{
     const path=storageDeletePath+(operation===fileDeleteType?
      targetRoot===npcDeleteRoot?'/npc-standalone':targetRoot===cinematicDeleteRoot?'/cinematic':targetRoot===backgroundDeleteRoot?'/background':targetRoot===backgroundLayerDeleteRoot?'/background-layer':targetRoot===assemblyPropDeleteRoot?'/assembly-prop':targetRoot===mapDeleteRoot?'/map':targetRoot===assemblyDeleteRoot?'/assembly':targetRoot===actorDeleteRoot?'/actor':targetRoot===storyDeleteRoot?'/story':targetRoot===characterPlanDeleteRoot?'/character-plan':targetRoot===motionPresetDeleteRoot?'/motion-preset':targetRoot===uiDeleteRoot?'/ui':targetRoot===titleDeleteRoot?'/title':targetRoot===effectDeleteRoot?'/effect':targetRoot===ttsDeleteRoot?'/tts':targetRoot===npcAnimationItemDeleteRoot?'/npc-animation-item':targetRoot===npcPortraitGroupDeleteRoot?'/npc-portrait-group':targetRoot===npcDesignVariantDeleteRoot?'/npc-design-variant':'':'');
     const data=await transport({port:8030,path,method:'GET',deadline:5000,signal});
     if(!exact(data,['enabled','schemaVersion','roots'])||data.enabled!==true||data.schemaVersion!==singleTargetDeleteSchema||
        !Array.isArray(data.roots)||!data.roots.length||
        !data.roots.every((root,i)=>[conceptDeleteRoot,npcDeleteRoot,audioDeleteRoot,propDeleteRoot,cinematicDeleteRoot,backgroundDeleteRoot,mapDeleteRoot,backgroundLayerDeleteRoot,assemblyPropDeleteRoot,assemblyDeleteRoot,actorDeleteRoot,propDocumentDeleteRoot,storyDeleteRoot,characterPlanDeleteRoot,motionPresetDeleteRoot,uiDeleteRoot,titleDeleteRoot,effectDeleteRoot,ttsDeleteRoot,npcAnimationItemDeleteRoot,npcPortraitGroupDeleteRoot,npcDesignVariantDeleteRoot].includes(root)&&(i===0||data.roots[i-1]<root)))return false;
     return operation===undefined||operation===fileDeleteType&&data.roots.includes(targetRoot??propDeleteRoot)||data.roots.includes(roots.get(operation));
    }catch{return false;}
   }
   operation??='npc.delete-folder';
   try{
    const concept=operation==='concept.category-delete';
    if(!concept&&operation!=='npc.delete-folder')return false;
    const data=await transport({port:8030,path:concept?conceptCategoryPath:deletePath,method:'GET',deadline:5000,signal});
    return exact(data,['enabled','schemaVersion'])&&data.enabled===true&&data.schemaVersion===(concept?'workflow.concept-category-write.v1':receiptSchema);
   }catch{return false;}
  },
  async motionFbxReady(signal){
   try{return (await transport({port:8030,path:motionFbxPath,method:'GET',deadline:5000,signal}))?.enabled===true;}
   catch{return false;}
  },
  async readMotionFbx(claim,signal){
   return transport({port:8030,path:motionFbxPath+'/read',method:'POST',body:{claim},deadline:30000,signal,maxReply:2*1024*1024});
  },
  async publishMotionFbx(claim,clips,signal){
   return transport({port:8030,path:motionFbxPath+'/publish',method:'POST',body:{claim,clips},deadline:120000,signal});
  },
  async cinematicPlaybackReady(signal){
   try{
    const data=await transport({port:8030,path:cinematicPlaybackPath,method:'GET',deadline:5000,signal});
    return exact(data,['enabled','schemaVersion'])&&data.enabled===true&&data.schemaVersion===cinematicPlaybackCapability;
   }catch{return false;}
  },
  async updateCinematicPlayback(claim){
   if(!exact(claim,['officialRequestId','taskId','projectId','payloadSha256','claimStamp'])||claim.projectId!=='binari'||
      !Number.isSafeInteger(claim.claimStamp)||claim.claimStamp<1)throw Error('CINEMATIC_PLAYBACK_PORT_CLAIM');
   return await transport({port:8030,path:cinematicPlaybackPath,method:'POST',body:{claim},deadline:40_000});
  },
  async fileUpdateReady(signal){
   try{
    const data=await transport({port:8030,path:fileUpdatePds,method:'GET',deadline:5000,signal});
    return exact(data,['enabled','schemaVersion'])&&data.enabled===true&&data.schemaVersion==='workflow.file-update.v1';
   }catch{return false;}
  },
  async updateExactMetadata(claim){
   if(!exact(claim,['officialRequestId','taskId','projectId','payloadSha256','claimStamp'])||claim.projectId!=='binari'||
      !Number.isSafeInteger(claim.claimStamp)||claim.claimStamp<1)throw Error('FILE_UPDATE_PORT_CLAIM');
   return await transport({port:8030,path:fileUpdatePds,method:'POST',body:{claim},deadline:40_000});
  },
  async archiveCapability(operation,signal){
   if(!Object.hasOwn(archiveRoutes,operation))return false;
   const {path,schemaVersion}=archiveRoutes[operation];
   try{
    const data=await transport({port:8030,path,method:'GET',deadline:5000,signal});
    return exact(data,['enabled','schemaVersion'])&&data.enabled===true&&data.schemaVersion===schemaVersion;
   }catch{return false;}
  },
  async archiveExactSelection(operation,claim){
   if(!Object.hasOwn(archiveRoutes,operation)||!exact(claim,['officialRequestId','taskId','projectId','payloadSha256','claimStamp'])||
      claim.projectId!=='binari'||!Number.isSafeInteger(claim.claimStamp)||claim.claimStamp<1)throw Error('FILE_ARCHIVE_PORT_CLAIM');
   return await transport({port:8030,path:archiveRoutes[operation].path,method:'POST',body:{claim},deadline:40_000});
  },
  async heartbeat(signal){
   try{
    const data=await transport({port:8090,path:heartbeatPath,method:'POST',body:{serverName:'file-worker'},deadline:5000,signal});
    return exact(data,['ok'])&&data.ok===true;
   }catch{return false;}
  },
  async deleteTargets(command,binding,operation){
   const target=exactDeleteTarget(command);
   if(!exact(binding,['officialRequestId','taskId','projectId','payloadSha256','claimStamp'])||
      !Number.isSafeInteger(binding.claimStamp)||binding.claimStamp<0)throw Error('WORKFLOW_DELETE_CLAIM_STAMP_INVALID');
   const concept=target.kind==='concept-category';
   const audio=target.kind==='audio-directory';
   if((audio||operation===fileDeleteType)&&!singleTarget)throw Error('WORKFLOW_DELETE_TARGET_INVALID');
   const claim=operation===fileDeleteType?binding:{...binding,[concept?'categoryId':audio?'sourceRequestId':'npcId']:target.id};
   return await transport({port:8030,path:singleTarget?storageDeletePath:concept?conceptCategoryPath:deletePath,method:'POST',
    body:singleTarget?{claim,target:workflowDeleteFolder(command)}:{claim},deadline:120000});
  },
 };
}
