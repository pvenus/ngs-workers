import {armConnectionDeadline} from './connection-deadline.mjs';
import {request} from 'node:http';
import {exact} from './vendor/planner-f24d23a/planner.mjs';

export const presetPath='/v1/npcs/ownership/workflow-preset';
export const representativePath='/v1/npcs/ownership/workflow-plan-representative';
export const portraitPath='/v1/npcs/ownership/workflow-portrait-representative';
export const combatReferencePortraitPath='/v1/npcs/ownership/workflow-portrait-combat-reference';
export const combatDirectionPortraitPath='/v1/npcs/ownership/workflow-portrait-combat-direction';
export const idlePortraitPath='/v1/npcs/ownership/workflow-portrait-idle-reference';
export const directionPortraitPath='/v1/npcs/ownership/workflow-portrait-direction';
export const npcSpritesheetPath='/v1/npcs/ownership/workflow-spritesheet';
export const spriteRedrawPath='/v1/npcs/ownership/workflow-spritesheet-frame-redraw';
export const motionImagePath='/v1/motion-presets/workflow-convert-2d';
export const propBasePath='/v1/props/ownership/workflow-stage';
export const npcDirectDesignPath='/v1/npcs/ownership/workflow-design';
export const propImagePath='/v1/props/ownership/workflow-image';
export const heartbeatPath='/api/service-heartbeat';
const cinematicSourcePath='/v1/cinematics/ownership/workflow-source';
const layerPath='/v1/background-layers/ownership/workflow';
const backgroundSourcePath='/v1/cinematics/ownership/workflow-background';
const chainPath=Object.freeze({
 'background.pixel.workflow.cinematic':backgroundSourcePath+'-cinematic-source',
 'background.pixel.workflow.original':backgroundSourcePath+'-original',
 'background.pixel.workflow.spiritual':backgroundSourcePath+'-spiritual',
 'background.vision.workflow.original':backgroundSourcePath+'-original',
 'background.vision.workflow.spiritual':backgroundSourcePath+'-spiritual',
 'background.pixel.workflow.draft':backgroundSourcePath+'-pixel-draft'
});
const uiRoutes=Object.freeze({'npc.portrait.eight-way':{path:'/v1/npcs/ownership/workflow-portrait-eight-way',schema:'workflow.npc-portrait-eight-way.v1'},'npc.portrait.add':{path:'/v1/npcs/ownership/workflow-portrait-add',schema:'workflow.npc-portrait-add'},'ui.asset.generate':{path:'/v1/ui/ownership/workflow-asset/generate',schema:'workflow.ui-asset-generate.v1'}});
const routes={...uiRoutes,
 'npc.design.generate':{path:npcDirectDesignPath,readiness:npcDirectDesignPath+'/readiness',schema:'workflow.npc-design-write'},
 'npc.animation.spritesheet.frame.redraw.render':{path:spriteRedrawPath,schema:'workflow.npc-spritesheet-frame-redraw.v1'},
 'npc.animation.spritesheet.render-sheet':{path:npcSpritesheetPath,schema:'workflow.npc-spritesheet-write.v1'},
 'npc.animation.spritesheet.render':{path:npcSpritesheetPath,schema:'workflow.npc-spritesheet-write.v1'},...Object.fromEntries(Object.entries(chainPath).map(([op,path])=>[op,{path,schema:'workflow.background-pixel-write.v1'}])),
 'cinematic.source.generate':{path:cinematicSourcePath,schema:'workflow.cinematic-source-write.v1'},
 'prop.generate.base':{path:propBasePath,schema:'workflow.prop-stage.v1'},
 'prop.generate.pixel-source':{path:propBasePath,schema:'workflow.prop-stage.v1'},
 'prop.image-generate':{path:propImagePath,schema:'workflow.prop-image-write.v1'},
 'motion-preset.convert-2d.image':{path:motionImagePath,schema:'workflow.motion-preset-convert-2d.v1'},
 'npc.portrait-representative':{path:portraitPath,schema:'workflow.representative-portrait-write.v1'},
 'npc.portrait-idle-reference':{path:idlePortraitPath,schema:'workflow.idle-reference-portrait-write.v1'},
 'npc.portrait-direction':{path:directionPortraitPath,schema:'workflow.direction-portrait-write.v1'},
 'npc.portrait-combat-reference':{path:combatReferencePortraitPath,schema:'workflow.combat-reference-portrait-write.v1'},
 'npc.portrait-combat-direction':{path:combatDirectionPortraitPath,schema:'workflow.combat-direction-portrait-write.v1'},
 'npc.preset':{path:presetPath,schema:'workflow.preset-publication-receipt.v1'},
 'npc.plan-representative':{path:representativePath+'?inputMode=folder-snapshot',schema:'workflow.representative-plan-write.v1'}
};
function claimOf(command,claimStamp){
 if(!Number.isSafeInteger(claimStamp)||claimStamp<0)throw Error('WORKFLOW_DOCUMENT_CLAIM_STAMP_INVALID');
 const {officialRequestId,taskId,projectId,npcId,payloadSha256}=command;
 return {officialRequestId,taskId,projectId,npcId,payloadSha256,claimStamp};
}

export function requestLocalJson({port,path,method,body,deadline,signal,responseLimit=65536,portraitRead=false,compositeRead=false,propBaseReference=false,propAsset=false,allowMissing=false}){
 return new Promise((resolve,reject)=>{
  const payload=body?Buffer.from(JSON.stringify(body)):null;
  const timeout=portraitRead||compositeRead?undefined:AbortSignal.timeout(deadline);
  const requestSignal=timeout&&signal?AbortSignal.any([signal,timeout]):signal??timeout;
  const connectError=Error(compositeRead?'WORKFLOW_CINEMATIC_PDS_CONNECT_TIMEOUT':'WORKFLOW_PORTRAIT_PDS_CONNECT_TIMEOUT');
  const fail=error=>reject(error===connectError?error:Error('DOCUMENT_WORKER_LOCAL_TRANSPORT'));
  const req=request({hostname:'127.0.0.1',port,path,method,agent:false,signal:requestSignal,
   headers:{Accept:propAsset?'image/png':'application/json',...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:{})}},resp=>{
   if(allowMissing&&resp.statusCode===404){resp.resume();resolve(null);return;}
   const propConflict=propBaseReference&&resp.statusCode===409;
   const contentType=propAsset?/^image\/png(?:\s*;|$)/i:/^application\/json(?:\s*;|$)/i;
   if((resp.statusCode!==200&&!propConflict)||!contentType.test(String(resp.headers['content-type']??''))){resp.destroy();fail();return;}
   let len=0;const chunks=[];
   resp.on('data',part=>{len+=part.length;if(len>(propConflict?1024:responseLimit)){req.destroy();fail();}else chunks.push(part);});
   resp.on('aborted',fail);resp.on('error',fail);
   resp.on('end',()=>{try{
    if(propAsset){resolve(Buffer.concat(chunks));return;}
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    if(propConflict){
     if(exact(body,['error'])&&body.error==='WORKFLOW_PROP_REFERENCE_CHANGED')
      reject(Error('WORKFLOW_PROP_REFERENCE_CHANGED'));
     else fail();
    }else resolve(body);
   }catch{fail();}});
  });
  if(portraitRead||compositeRead)armConnectionDeadline(req,deadline,connectError);
  req.on('error',fail);req.end(payload);
 });
}

export function localPorts({transport=requestLocalJson}={}){
 return {
  async capability(signal,operation='npc.preset'){
   try{
    if(operation==='background.layer.image'){
     const data=await transport({port:8030,path:layerPath+'/readiness',method:'GET',deadline:5000,signal});
     const required=['capability','createEnabled','updateEnabled'];
     const optional=['visionEnabled','regenerateEnabled','detailSplitEnabled','replaceEnabled'];
     return data?.capability==='workflow.background-layer-write.v1'&&
      required.every(k=>Object.hasOwn(data,k))&&Object.keys(data).every(k=>required.includes(k)||optional.includes(k))&&
      [data.createEnabled,data.updateEnabled].every(v=>typeof v==='boolean')&&
      optional.every(k=>!Object.hasOwn(data,k)||data[k]===true)&&
      (data.createEnabled||data.updateEnabled);
    }
    if(!Object.hasOwn(routes,operation))return false;
    const {path,readiness=path,schema}=routes[operation];
    const data=await transport({port:8030,path:readiness,method:'GET',deadline:5000,signal});
    return exact(data,['enabled','schemaVersion'])&&data.enabled===true&&data.schemaVersion===schema;
   }catch{return false;}
  },
  async heartbeat(signal,serverName='document-worker'){
   try{
    const data=await transport({port:8090,path:heartbeatPath,method:'POST',body:{serverName},deadline:5000,signal});
    return exact(data,['ok'])&&data.ok===true;
   }catch{return false;}
  },
  async publishExactPreset(command,claimStamp){
   const {predecessorReceiptRef,artifact}=command;
   return await transport({port:8030,path:presetPath,method:'POST',
    body:{claim:claimOf(command,claimStamp),artifact:JSON.parse(artifact),predecessorReceiptRef},deadline:120000});
  },
  async readRepresentative(command,claimStamp){
   return await transport({port:8030,path:representativePath+'/read',method:'POST',
    body:{claim:claimOf(command,claimStamp),inputMode:'folder-snapshot'},deadline:5000});
  },
  async readPortrait(command,claimStamp,signal){
   return await transport({port:8030,path:routes[command.operation].path+'/read',method:'POST',body:{claim:claimOf(command,claimStamp)},deadline:5000,signal,responseLimit:12*1024*1024,portraitRead:true});
  },
  async publishPortrait(command,claimStamp,basis,signal){
   return await transport({port:8030,path:routes[command.operation].path,method:'POST',
    body:{claim:claimOf(command,claimStamp),basis,artifact:JSON.parse(command.artifact)},deadline:120000,signal});
  },
  readUiAsset(operation,claim,signal,folderKey){
   return transport({port:8030,path:uiRoutes[operation].path+'/read',method:'POST',body:{claim,...(folderKey===undefined?{}:{folderKey})},deadline:15000,signal,responseLimit:12*1024*1024});
  },
  publishUiAsset(operation,claim,artifact,folderKey){
   return transport({port:8030,path:uiRoutes[operation].path,method:'POST',body:{claim,artifact,...(folderKey===undefined?{}:{folderKey})},deadline:120000});
  },
  async readCinematicSource(claim,signal,compositeRead=false){
   return await transport({port:8030,path:cinematicSourcePath+'/read',method:'POST',body:{claim},
    deadline:compositeRead?5000:45000,signal,responseLimit:31*1024*1024,...(compositeRead?{compositeRead}:{})});
  },
  readBackgroundLayer(claim,signal){
   return transport({port:8030,path:layerPath+'/read',method:'POST',body:{claim},deadline:45000,signal,responseLimit:65*1024*1024});
  },
  publishBackgroundLayer(claim,artifact){
   return transport({port:8030,path:layerPath+'/publish',method:'POST',body:{claim,artifact},deadline:120000});
  },
  reconcileBackgroundLayer(claim,signal){
   return transport({port:8030,path:layerPath+'/reconcile',method:'POST',body:{claim},deadline:20000,signal});
  },
  recoverBackgroundLayer(claim,signal){
   return transport({port:8030,path:layerPath+'/recover',method:'POST',body:{claim},deadline:20000,signal});
  },
  readBackgroundChain(operation,claim,signal){
   return transport({port:8030,path:chainPath[operation]+'/read',method:'POST',body:{claim},deadline:20000,signal,responseLimit:24*1024*1024});
  },
  publishBackgroundChain(operation,claim,artifact){
   return transport({port:8030,path:chainPath[operation],method:'POST',body:{claim,artifact},deadline:120000});
  },
  reconcileBackgroundChain(operation,claim,signal){
   return transport({port:8030,path:chainPath[operation]+'/reconcile',method:'POST',body:{claim},deadline:10000,signal});
  },
  async readCinematicConcept(signal,scope='cinematic'){
   // The loopback PDS provides the canonical Filex snapshot. The worker
   // scopes the snapshot to the sole registered cinematic design section.
   return await transport({port:8030,path:'/api/concept/reference?scope='+scope,method:'GET',deadline:8000,signal,responseLimit:2*1024*1024});
  },
  async publishCinematicSource(claim,artifact){
   return await transport({port:8030,path:cinematicSourcePath,method:'POST',body:{claim,artifact},deadline:120000});
  },
  async reconcileCinematicSource(claim,signal){
   return await transport({port:8030,path:cinematicSourcePath+'/reconcile',method:'POST',body:{claim},deadline:10000,signal});
  },
  async readPropBase(claim,signal,withReference=false){
   return transport({port:8030,path:propBasePath+'/read',method:'POST',body:{claim},deadline:withReference?20000:5000,signal,responseLimit:withReference?12*1024*1024:128*1024,propBaseReference:withReference});
  },
  async fetchPropPixelSourceAsset(claim,signal){
   return transport({port:8030,path:propBasePath+'/asset',method:'POST',body:{claim,purpose:'input',index:null},deadline:20000,signal,responseLimit:8*1024*1024,propAsset:true});
  },
  async publishPropBase(claim,artifact){
   return transport({port:8030,path:propBasePath,method:'POST',body:{claim,artifact},deadline:120000});
  },
  readNpcDirectDesign(claim,signal){
   return transport({port:8030,path:npcDirectDesignPath+'/read',method:'POST',body:{claim},deadline:15000,signal,responseLimit:Math.ceil(8*1024*1024/3)*8+64*1024});
  },
  publishNpcDirectDesign(claim,artifact){
   return transport({port:8030,path:npcDirectDesignPath+'/raw',method:'POST',body:{claim,artifact},deadline:120000});
  },
  resultNpcDirectDesign(claim,signal){
   return transport({port:8030,path:npcDirectDesignPath+'/raw/result',method:'POST',body:{claim},deadline:10000,signal});
  },
  reconcileNpcDirectDesign(claim,signal){
   return transport({port:8030,path:npcDirectDesignPath+'/raw/reconcile',method:'POST',body:{claim},deadline:10000,signal});
  },
  async readPropDesign(claim,signal){
   return transport({port:8030,path:propImagePath+'/read',method:'POST',body:{claim},deadline:5000,signal,responseLimit:128*1024});
  },
  async publishPropImage(claim,artifact){
   return transport({port:8030,path:propImagePath,method:'POST',body:{claim,artifact},deadline:120000});
  },
  async readNpcSpritesheet(claim,signal){
   return await transport({port:8030,path:npcSpritesheetPath+'/read',method:'POST',body:{claim},deadline:15000,signal});
  },
  async readNpcSpritesheetAsset(claim,signal,frameIndex){
   return await transport({port:8030,path:npcSpritesheetPath+'/asset',method:'POST',body:frameIndex===undefined?{claim}:{claim,frameIndex},deadline:20000,signal,responseLimit:8*1024*1024,propAsset:true});
  },
  readSpriteFrameRedraw(claim,signal){
   return transport({port:8030,path:spriteRedrawPath+'/read',method:'POST',body:{claim},deadline:15000,signal});
  },
  readSpriteFrameRedrawAsset(claim,source,signal){
   return transport({port:8030,path:spriteRedrawPath+'/asset',method:'POST',body:{claim,source},deadline:20000,signal,responseLimit:8*1024*1024,propAsset:true});
  },
  readSpriteFrameRedrawResult(claim,signal){
   return transport({port:8030,path:spriteRedrawPath+'/result',method:'POST',body:{claim},deadline:15000,signal,allowMissing:true});
  },
  publishSpriteFrameRedraw(claim,artifact,signal){
   return transport({port:8030,path:spriteRedrawPath+'/publish',method:'POST',body:{claim,artifact},deadline:120000,signal});
  },
  async readMotionImage(claim,signal){
   return transport({port:8030,path:motionImagePath+'/read',method:'POST',body:{claim},deadline:5000,signal});
  },
  async publishMotionImage(claim,artifact){
   return transport({port:8030,path:motionImagePath,method:'POST',body:{claim,artifact},deadline:120000});
  },
  async publishRepresentative(command,claimStamp,basis){
   return await transport({port:8030,path:representativePath,method:'POST',
    body:{claim:claimOf(command,claimStamp),basis,artifact:JSON.parse(command.artifact)},deadline:120000});
  },
 };
}
