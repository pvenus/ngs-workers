import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {hex,need,validRawPng} from './npc-spritesheet-checkpoint.mjs';
import {nextSprite,runSprite} from './npc-spritesheet-tasks.mjs';
export {npcSpritesheetOperation,spriteDirections} from './npc-spritesheet-tasks.mjs';
export const nextNpcSpritesheetFromPath=dbPath=>nextSprite(dbPath);
export async function runNpcSpritesheetFromPath({pds,renderSpriteSheet,signal,...options}){
 return runSprite({...options,signal,perform:async({input,claim,checkpoint})=>{
  try{return (await checkpoint.read(claim,input)).reference;}catch(error){if(error.code!=='ENOENT')throw error;}
  const basis=await pds.readNpcSpritesheet(claim,signal).catch(()=>{throw Error('NPC_SPRITESHEET_REFERENCE_READ_FAILED');});
  const {reference,referenceSha256,...snapshot}=basis??{}, {variant,...request}=input;
  need(canonical(snapshot)===canonical({...request,variants:[variant]})&&
   exact(reference,['referencePath','sha256','direction','stage'])&&typeof reference.referencePath==='string'&&
   reference.referencePath.startsWith('npcs/'+input.npcId+'/assets/portraits/')&&reference.referencePath.endsWith('.png')&&
   hex.test(referenceSha256??'')&&reference.sha256===referenceSha256&&
   (reference.direction===input.direction||input.direction==='e'&&reference.direction==='se'||input.direction==='w'&&reference.direction==='sw')&&
   ['original','quarter','pixel','sprite-quarter','sprite-pixel'].includes(reference.stage),'NPC_SPRITESHEET_REFERENCE_UNVERIFIED');
  const ref=await pds.readNpcSpritesheetAsset(claim,signal).catch(()=>{throw Error('NPC_SPRITESHEET_REFERENCE_ASSET_FAILED');});
  need(validRawPng(ref)&&sha(ref)===referenceSha256,'NPC_SPRITESHEET_REFERENCE_BYTES_CHANGED');
  const raw=await renderSpriteSheet({npcId:input.npcId,motionPrompt:input.motionPrompt,direction:input.direction,
   referenceDirection:reference.direction,variant,reference:{assetId:referenceSha256+'.png',sha256:referenceSha256,base64:ref.toString('base64')}},{signal});
  return checkpoint.put(claim,input,referenceSha256,raw,signal);
 }});
}
