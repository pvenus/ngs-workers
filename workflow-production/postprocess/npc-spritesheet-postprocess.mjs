import {runManifestMutationFromPath} from '../file/cinematic-playback-worker.mjs';
import {fileUpdateType,fileUpdateTaskKey,fileUpdatePds,spriteBatchTargetId,spriteEditStages} from '../file/file-update-envelope.mjs';
import {nextWorkflowTaskFromPath} from './workflow-ready.mjs';
import {requestLocalJson as requestLocalAsset} from '../image/local-ports.mjs';
import {PlaybackRevisionConflict,requestLocalJson} from '../file/local-ports.mjs';
import {sha} from './vendor/planner-f24d23a/envelope.mjs';
import {need} from '../image/npc-spritesheet-checkpoint.mjs';
import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {nativeGrid,v2vSheetGeometry,legacySheetGeometry,packSpritesheet,pngSheetShape,cutSpritesheet,translateFrame,spriteFrameSize} from './npc-spritesheet-layout.mjs';
import {raw,SpritePdsPublicationError} from './postprocess-ports.mjs';
const path='/v1/npcs/ownership/workflow-spritesheet';
export const nextSpritePostprocess=(dbPath,{scale=true}={})=>(scale?['assemble','split','prepare','pixel','postprocess']:['assemble','split','prepare']).map(stage=>{const job=nextSprite(dbPath,stage);return job&&{...job,stage};}).find(Boolean)??null;
export const spritePostprocessPorts=({transport=raw,port=8030}={})=>({
 async publish(claim,referenceSha256,artifact){
  return JSON.parse(await transport({port,path,body:{claim,referenceSha256,artifacts:[artifact]},timeout:120000,type:'application/json'}));
 }
});
export async function runSpritePostprocess({signal,pds,renderScale,pack=packSpritesheet,cut=cutSpritesheet,stage='postprocess',...options}){
 return runSprite({...options,stage,signal,perform:async({claim,input,predecessor,source,checkpoint,markPublication,publicationItemId})=>{
  const {raw,referenceSha256}=await checkpoint.read({...claim,taskId:predecessor.task_id},input,predecessor.result_ref);

  const inputShape=pngSheetShape(raw);
  const frameCountRequested=input.v2vFrameCount??16;
  const legacy=stage==='postprocess';
  const geometry=legacy?legacySheetGeometry:stage==='assemble'?v2vSheetGeometry(2,frameCountRequested):nativeGrid(inputShape.width,inputShape.height);
  const {width,height,columns,rows,frameCount}=geometry;
  if(stage==='assemble')need(inputShape.width===width&&inputShape.height===height,'NPC_SPRITESHEET_V2V_NORMALIZE_OUTPUT_INVALID');
  need(width>=columns&&height>=rows,'NPC_SPRITESHEET_LAYOUT_INVALID');
  let packed=legacy?await pack(raw,{signal,geometry}):raw;
  if(stage==='pixel'||stage==='postprocess'&&input.variant==='pixel'){
   // Prompt-generated pixel sheets keep one palette across the packed atlas.
   // The independent V2V base is always quarter and does not enter this stage.
   [packed]=await renderScale({frames:[packed],width,height,outputWidth:width,outputHeight:height,pixelPostprocess:true,signal});
  }
  const size=pngSheetShape(packed);
  need(size.width===width&&size.height===height&&packed.length<=(stage==='postprocess'?5:8)*1024*1024,'NPC_SPRITESHEET_LAYOUT_INVALID');
  signal?.throwIfAborted();
  if(stage==='pixel')return checkpoint.put(claim,input,referenceSha256,packed,signal);
  const frames=['split','assemble'].includes(stage)?await cut(packed,{signal,geometry}):null;
  const [frameWidth,frameHeight]=spriteFrameSize(width,height,geometry);
  const resultRef='binari/npcs/'+input.npcId+'/spritesheets/'+publicationItemId+'/'+input.direction+'/'+input.variant+'/metadata.json';
  const artifact=frames?{variant:input.variant,frames:frames.map(frame=>({base64:frame.toString('base64'),bytes:frame.length,sha256:sha(frame)})),width:frameWidth,height:frameHeight,columns,rows,frameCount,sourceWidth:width,sourceHeight:height}:
   {variant:input.variant,base64:packed.toString('base64'),bytes:packed.length,sha256:sha(packed),...geometry};
  if(stage==='assemble'){
   const original=await checkpoint.read({...claim,taskId:source.task_id},input,source.result_ref);
   const originalShape=pngSheetShape(original.raw);
   const base=v2vSheetGeometry(1,frameCountRequested);
   need(originalShape.width===base.width&&originalShape.height===base.height&&original.referenceSha256===referenceSha256,
     'NPC_SPRITESHEET_BASE_SHEET_UNVERIFIED');
   artifact.sourceSheet={width:base.width,height:base.height,base64:original.raw.toString('base64'),bytes:original.raw.length,sha256:sha(original.raw)};
   // Replacement is scoped to the selected edition. It cannot republish
   // or overwrite an independently editable source edition.
   if(publicationItemId===claim.officialRequestId){
    const sourceFrames=await cut(original.raw,{signal,geometry:base});
    artifact.sourceFrames=sourceFrames.map(frame=>({base64:frame.toString('base64'),bytes:frame.length,sha256:sha(frame)}));
   }

  }
  // A failed PDS save may invalidate the exact claim. Retrying the same
  // packet can obscure the original failure or replay an uncertain write.
  let receipt;
  try{receipt=await pds.publish(claim,referenceSha256,artifact);}
  catch(error){
   if(error instanceof SpritePdsPublicationError){
    if(!error.denied)markPublication(error.diagnostic);
    throw error;
   }
   markPublication({pdsCode:'PDS_TRANSPORT_OR_RESPONSE_INVALID',publication:'unconfirmed'});
   throw Error('NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED');
  }
  const verified=receipt?.ok===true&&receipt.resultRef===resultRef;
  markPublication(verified?undefined:{pdsStatus:200,pdsCode:'PDS_RECEIPT_MISMATCH',publication:'unconfirmed'});
  need(verified,'NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED');
  return resultRef;
 }});
}


export function nextSpriteEdit(dbPath){
 // Prefer advancing an already started Apply rather than reserving new batches.
 for(const {stage,key,predecessorKey} of [...spriteEditStages].reverse()){
  const job=nextWorkflowTaskFromPath(dbPath,{workerType:'postprocess',taskType:fileUpdateType,taskKey:key,predecessorKey});
  if(job)return {...job,spriteEditStage:stage};
 }
 return nextWorkflowTaskFromPath(dbPath,{workerType:'postprocess',taskType:fileUpdateType,taskKey:fileUpdateTaskKey,predecessorKey:null});
}
export const runSpriteEdit=(options)=>runManifestMutationFromPath({...options,operation:fileUpdateType,spriteEdit:true});
export function spriteEditPorts({fetchLocal=opts=>opts.propAsset?requestLocalAsset(opts):requestLocalJson(opts),translate=translateFrame}={}){
 return {async updateExactMetadata(claim,input,signal,stage){
  const request=(suffix,body,deadline,extra={})=>fetchLocal({port:8030,path:fileUpdatePds+suffix,method:'POST',body,deadline,signal,...extra});
  async function translateAsset(sha256,offset,index,shape){
   signal?.throwIfAborted();
   const inputBytes=await request('/asset',index===undefined?{claim}:{claim,index},25000,
     {propAsset:true,responseLimit:(shape?8:5)*1024*1024});
   need(sha(inputBytes)===sha256,'NPC_SPRITESHEET_EDIT_SOURCE_CHANGED');
   if(shape){
    const {width,height}=pngSheetShape(inputBytes);
    need(width===shape.width&&height===shape.height,'NPC_SPRITESHEET_EDIT_SOURCE_CHANGED');
   }
   const output=await translate(inputBytes,offset,{signal});
   return {sha256:sha(output),bytes:output.length,base64:output.toString('base64')};
  }
  const batch=spriteBatchTargetId(input.target?.path);
  need(batch?spriteEditStages.some(s=>s.stage===stage):stage===undefined,'NPC_SPRITESHEET_EDIT_STAGE_INVALID');
  let artifact;
  if(batch&&stage==='position'){
   const {width,height}=await request('/read',{claim},25000);
   need(Number.isInteger(width)&&Number.isInteger(height)&&width>=1&&height>=1&&width<=1024&&height<=1024,
     'NPC_SPRITESHEET_EDIT_INPUT_INVALID');
   const {basis,frames}=input.content;
   const translations=frames.filter(({x,y,scaleX=100,scaleY=100})=>x||y||scaleX!==100||scaleY!==100).sort((a,b)=>a.index-b.index);
   need(translations.every(({x,y})=>Math.abs(x)<=width&&Math.abs(y)<=height),'NPC_SPRITESHEET_EDIT_INPUT_INVALID');
   artifact={frames:[]};
   for(const {index,x,y,scaleX=100,scaleY=100} of translations){
    const media=await translateAsset(basis[index],{x,y,scaleX,scaleY,nearest:input.target.path.endsWith('/pixel/frames')},index,{width,height});
    artifact.frames.push({index,...media});
   }
  }else if(!batch)artifact=await translateAsset(input.content.sha256,input.content);
  signal?.throwIfAborted();
  const publish=()=>request('',artifact?{claim,artifact}:{claim},120000);
  try{return await publish();}catch(error){if(error instanceof PlaybackRevisionConflict)throw error;signal?.throwIfAborted();return publish();}
 }};
}
