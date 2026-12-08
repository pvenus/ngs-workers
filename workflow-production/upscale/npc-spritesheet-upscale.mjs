import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {need} from '../image/npc-spritesheet-checkpoint.mjs';
import {finalizeV2vSpriteLadder} from '../postprocess/sprite-scale-publish.mjs';

export function createNpcSpriteUpscale({call,finalize=finalizeV2vSpriteLadder}){
 const base='/v1/npcs/ownership/workflow-spritesheet';
 return {
  // Advertised only when PDS and Filex support the complete publication path.
  async ready(signal){
   try {const capability=await call(base+'/scale-ready',{signal,timeout:5000,maxJsonBytes:2048});return capability?.enabled===true&&capability.schemaVersion==='workflow.npc-spritesheet-scale-write';}
   catch(error){signal?.throwIfAborted();return false;}
  },
  next:dbPath=>nextSprite(dbPath,'upscale'),
  run({renderNpc,signal,...job}){
   return runSprite({...job,stage:'upscale',signal,perform:async({claim,input,predecessor,checkpoint,markPublication})=>{
    const {raw,marginByFrame,referenceSha256}=await checkpoint.read({...claim,taskId:predecessor.task_id},input,predecessor.result_ref);
    const payload=body=>({claim,referenceSha256,...body});
    let resultRef;
    await finalize(raw,marginByFrame,{signal,
     upscale2x:({frames,width,height,signal})=>checkpoint.upscalePass({claim,predecessor,frames,width,height,render:renderNpc,signal}),
     writeAsset:({scale,name,sha256,bytes,signal})=>call(base+'/scale-stage',{signal,body:payload({scale,name,sha256,bytes:bytes.length,base64:bytes.toString('base64')}),timeout:120000,maxJsonBytes:2048}),
     async publishManifest({signal,...artifact}){
      markPublication();
      const ack=await call(base+'/scale-commit',{signal,body:payload({artifact}),timeout:180000,maxJsonBytes:4096});
      resultRef=['binari/npcs',input.npcId,'spritesheets',claim.officialRequestId,input.direction,input.variant,'metadata.json'].join('/');
      need(ack?.ok===true&&ack.resultRef===resultRef,'NPC_SPRITESHEET_PUBLICATION_UNCONFIRMED');
      return ack;
     }
    });
    return resultRef;
   }});
  }
 };
}
