import {runManifestMutationFromPath} from '../file/cinematic-playback-worker.mjs';
import {fileUpdateType,fileUpdateTaskKey,fileUpdatePds} from '../file/file-update-envelope.mjs';
import {nextWorkflowTaskFromPath} from './workflow-ready.mjs';
import {requestLocalJson} from '../image/local-ports.mjs';
import {sha} from './vendor/planner-f24d23a/envelope.mjs';
import {need} from '../image/npc-spritesheet-checkpoint.mjs';
import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {npcSheetGeometry,packSpritesheet,pngSheetShape,translateSpriteRgba} from './npc-spritesheet-layout.mjs';
import {raw} from './postprocess-ports.mjs';
const path='/v1/npcs/ownership/workflow-spritesheet';
export const nextSpritePostprocess=dbPath=>nextSprite(dbPath,true);
export const spritePostprocessPorts=()=>({
 async publish(claim,referenceSha256,artifact){
  return JSON.parse(await raw({path,body:{claim,referenceSha256,artifacts:[artifact]},timeout:120000,type:'application/json'}));
 }
});
export async function runSpritePostprocess({signal,pds,renderScale,pack=packSpritesheet,...options}){
 return runSprite({...options,finish:true,signal,perform:async({claim,input,predecessor,checkpoint,markPublication})=>{
  const {raw,referenceSha256}=await checkpoint.read({...claim,taskId:predecessor.task_id},input,predecessor.result_ref);
  const {width,height}=npcSheetGeometry;
  let packed=await pack(raw,{signal});
  if(input.variant==='pixel'){
   // The V2V finalizer uses one palette over the whole PNG sequence. Applying
   // that same palette over this packed transparent atlas gives the same
   // color/alpha semantics without splitting and rewriting the nine cells.
   [packed]=await renderScale({frames:[packed],width,height,outputWidth:width,outputHeight:height,pixelPostprocess:true,signal});
  }
  const size=pngSheetShape(packed);
  need(size.width===width&&size.height===height&&packed.length<=5*1024*1024,'NPC_SPRITESHEET_LAYOUT_INVALID');
  signal?.throwIfAborted();
  const resultRef='binari/npcs/'+input.npcId+'/spritesheets/'+claim.officialRequestId+'/'+input.direction+'/'+input.variant+'/metadata.json';
  markPublication();
  let verified=false;
  for(let attempt=0;attempt<2&&!verified;attempt++){
   try{
    const artifact={variant:input.variant,base64:packed.toString('base64'),bytes:packed.length,sha256:sha(packed),...npcSheetGeometry};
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
export function spriteEditPorts({fetchLocal=requestLocalJson,pack=packSpritesheet}={}){
 return {async updateExactMetadata(claim,input,signal){
  const inputBytes=await fetchLocal({port:8030,path:fileUpdatePds+'/asset',method:'POST',body:{claim},deadline:25000,signal,
    propAsset:true,responseLimit:5*1024*1024});
  need(sha(inputBytes)===input.content.sha256,'NPC_SPRITESHEET_EDIT_SOURCE_CHANGED');
  const output=await pack(inputBytes,{signal,transform:(raw,w,h)=>translateSpriteRgba(raw,w,h,input.content.offsets)});
  const variant=input.target.path.split('/').at(-1);
  const artifact={variant,sha256:sha(output),bytes:output.length,base64:output.toString('base64'),...npcSheetGeometry};
  const publish=()=>fetchLocal({port:8030,path:fileUpdatePds,method:'POST',body:{claim,artifact},deadline:120000,signal});
  try{return await publish();}catch(error){signal?.throwIfAborted();return publish();}
 }};
}
