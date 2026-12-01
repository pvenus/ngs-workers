import {sha} from './vendor/planner-f24d23a/envelope.mjs';
import {need} from '../image/npc-spritesheet-checkpoint.mjs';
import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {npcSheetGeometry,packSpritesheet,pngSheetShape} from './npc-spritesheet-layout.mjs';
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
