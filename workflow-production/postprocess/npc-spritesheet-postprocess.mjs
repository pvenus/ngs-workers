import {runManifestMutationFromPath} from '../file/cinematic-playback-worker.mjs';
import {fileUpdateType,fileUpdateTaskKey,fileUpdatePds} from '../file/file-update-envelope.mjs';
import {nextWorkflowTaskFromPath} from './workflow-ready.mjs';
import {requestLocalJson} from '../image/local-ports.mjs';
import {sha} from './vendor/planner-f24d23a/envelope.mjs';
import {need} from '../image/npc-spritesheet-checkpoint.mjs';
import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {npcSheetGeometry,legacySheetGeometry,sheetGeometryForSize,packSpritesheet,pngSheetShape,cutSpritesheet,translateFrame} from './npc-spritesheet-layout.mjs';
import {raw} from './postprocess-ports.mjs';
const path='/v1/npcs/ownership/workflow-spritesheet';
export const nextSpritePostprocess=dbPath=>['split','pixel','postprocess'].map(stage=>{const job=nextSprite(dbPath,stage);return job&&{...job,stage};}).find(Boolean)??null;
export const spritePostprocessPorts=()=>({
 async publish(claim,referenceSha256,artifact){
  return JSON.parse(await raw({path,body:{claim,referenceSha256,artifacts:[artifact]},timeout:120000,type:'application/json'}));
 }
});
export async function runSpritePostprocess({signal,pds,renderScale,pack=packSpritesheet,cut=cutSpritesheet,stage='postprocess',...options}){
 return runSprite({...options,stage,signal,perform:async({claim,input,predecessor,checkpoint,markPublication})=>{
  const {raw,referenceSha256}=await checkpoint.read({...claim,taskId:predecessor.task_id},input,predecessor.result_ref);
  const pixelSplit=stage==='split'&&input.variant==='pixel';
  const inputShape=pngSheetShape(raw);
  const geometry=pixelSplit?sheetGeometryForSize(inputShape.width,inputShape.height):stage==='postprocess'?legacySheetGeometry:npcSheetGeometry;
  need(geometry,'NPC_SPRITESHEET_LAYOUT_INVALID');
  const {width,height,columns,rows,frameCount}=geometry;
  let packed=pixelSplit?raw:await pack(raw,{signal,geometry});
  if(stage==='pixel'||stage==='postprocess'&&input.variant==='pixel'){
   // The V2V finalizer uses one palette over the whole PNG sequence. Applying
   // that same palette over this packed transparent atlas gives the same
   // color/alpha semantics without splitting and rewriting the cells.
   [packed]=await renderScale({frames:[packed],width,height,outputWidth:width,outputHeight:height,pixelPostprocess:true,signal});
  }
  const size=pngSheetShape(packed);
  need(size.width===width&&size.height===height&&packed.length<=(stage==='postprocess'?5:8)*1024*1024,'NPC_SPRITESHEET_LAYOUT_INVALID');
  signal?.throwIfAborted();
  if(stage==='pixel')return checkpoint.put(claim,input,referenceSha256,packed,signal);
  const frames=stage==='split'?await cut(packed,{signal}):null;
  const resultRef='binari/npcs/'+input.npcId+'/spritesheets/'+claim.officialRequestId+'/'+input.direction+'/'+input.variant+'/metadata.json';
  markPublication();
  let verified=false;
  for(let attempt=0;attempt<2&&!verified;attempt++){
   try{
    const artifact=frames?{variant:input.variant,frames:frames.map(frame=>({base64:frame.toString('base64'),bytes:frame.length,sha256:sha(frame)})),width:width/columns,height:height/rows,columns,rows,frameCount}:
     {variant:input.variant,base64:packed.toString('base64'),bytes:packed.length,sha256:sha(packed),...geometry};
    const receipt=await pds.publish(claim,referenceSha256,artifact);
    verified=receipt?.ok===true&&receipt.resultRef===resultRef;
   }catch{}
  }
  need(verified,'NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED');
  return resultRef;
 }});
}


export const nextSpriteEdit=dbPath=>nextWorkflowTaskFromPath(dbPath,{workerType:'postprocess',taskType:fileUpdateType,taskKey:fileUpdateTaskKey,predecessorKey:null});
export const runSpriteEdit=(options)=>runManifestMutationFromPath({...options,operation:fileUpdateType,spriteEdit:true});
export function spriteEditPorts({fetchLocal=requestLocalJson,translate=translateFrame}={}){
 return {async updateExactMetadata(claim,input,signal){
  const inputBytes=await fetchLocal({port:8030,path:fileUpdatePds+'/asset',method:'POST',body:{claim},deadline:25000,signal,
    propAsset:true,responseLimit:5*1024*1024});
  need(sha(inputBytes)===input.content.sha256,'NPC_SPRITESHEET_EDIT_SOURCE_CHANGED');
  const output=await translate(inputBytes,input.content,{signal});
  const artifact={sha256:sha(output),bytes:output.length,base64:output.toString('base64')};
  const publish=()=>fetchLocal({port:8030,path:fileUpdatePds,method:'POST',body:{claim,artifact},deadline:120000,signal});
  try{return await publish();}catch(error){signal?.throwIfAborted();return publish();}
 }};
}
