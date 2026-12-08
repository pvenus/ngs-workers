import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {hex,need,validRawPng} from './npc-spritesheet-checkpoint.mjs';
import {assembleV2vBaseHalves,prepareV2vBaseHalves,pngSheetShape} from '../postprocess/npc-spritesheet-layout.mjs';
import {nextSprite,runSprite} from './npc-spritesheet-tasks.mjs';
export {npcSpritesheetOperation,spriteDirections} from './npc-spritesheet-tasks.mjs';
export const nextNpcSpritesheetFromPath=dbPath=>nextSprite(dbPath);
export async function runNpcSpritesheetFromPath({pds,renderSpriteSheet,packV2v=prepareV2vBaseHalves,assembleV2v=assembleV2vBaseHalves,signal,...options}){
 return runSprite({...options,signal,perform:async({input,claim,checkpoint})=>{
  try{return (await checkpoint.read(claim,input)).reference;}catch(error){if(error.code!=='ENOENT')throw error;}
  const basis=await pds.readNpcSpritesheet(claim,signal).catch(()=>{throw Error('NPC_SPRITESHEET_REFERENCE_READ_FAILED');});
  const {reference,referenceSha256,v2vFrames,...snapshot}=basis??{}, {variant,...request}=input;
  const v2v=Object.hasOwn(input,'v2vItemId');
  need(canonical(snapshot)===canonical({...request,variants:[variant]})&&
   exact(reference,['referencePath','sha256','direction','stage'])&&typeof reference.referencePath==='string'&&
   reference.referencePath.startsWith('npcs/'+input.npcId+'/assets/portraits/')&&reference.referencePath.endsWith('.png')&&
   hex.test(referenceSha256??'')&&reference.sha256===referenceSha256&&
   (v2v?reference.direction==='center'&&reference.stage==='original':
    v2vFrames===undefined&&(reference.direction===input.direction||input.direction==='e'&&reference.direction==='se'||input.direction==='w'&&reference.direction==='sw')&&
    ['original','quarter','pixel','sprite-quarter','sprite-pixel'].includes(reference.stage)),'NPC_SPRITESHEET_REFERENCE_UNVERIFIED');
  const ref=await pds.readNpcSpritesheetAsset(claim,signal).catch(()=>{throw Error('NPC_SPRITESHEET_REFERENCE_ASSET_FAILED');});
  need(validRawPng(ref)&&sha(ref)===referenceSha256,'NPC_SPRITESHEET_REFERENCE_BYTES_CHANGED');
  const asset=bytes=>{const sha256=sha(bytes);return {assetId:sha256+'.png',sha256,base64:bytes.toString('base64')};};
  const args={npcId:input.npcId,direction:input.direction,referenceDirection:reference.direction,variant,reference:asset(ref)};
  let rendered;
  if(v2v){
   need(Array.isArray(v2vFrames)&&v2vFrames.length===16&&v2vFrames.every((frame,n)=>
    exact(frame,['index','sha256','width','height'])&&Number.isSafeInteger(frame.index)&&frame.index>=0&&
    (n===0||frame.index>v2vFrames[n-1].index)&&hex.test(frame.sha256??'')&&
    Number.isSafeInteger(frame.width)&&Number.isSafeInteger(frame.height)&&frame.width>0&&frame.height>0&&
    frame.width===v2vFrames[0].width&&frame.height===v2vFrames[0].height),'NPC_SPRITESHEET_V2V_FRAMES_UNVERIFIED');
   const frames=[];
   for(const frame of v2vFrames){
    signal?.throwIfAborted();
    const bytes=await pds.readNpcSpritesheetAsset(claim,signal,frame.index).catch(()=>{throw Error('NPC_SPRITESHEET_V2V_FRAME_ASSET_FAILED');});
    need(Buffer.isBuffer(bytes)&&sha(bytes)===frame.sha256,'NPC_SPRITESHEET_V2V_FRAME_BYTES_CHANGED');
    const shape=pngSheetShape(bytes,{rgba:false});
    need(shape.width===frame.width&&shape.height===frame.height,'NPC_SPRITESHEET_V2V_FRAME_SIZE_CHANGED');
    frames.push(bytes);
   }
   const {halves,boxes}=await packV2v(frames,{signal});
   need(Array.isArray(halves)&&halves.length===2&&halves.every(validRawPng)&&Array.isArray(boxes)&&boxes.length===16,
    'NPC_SPRITESHEET_REFERENCE_MARGINS_INVALID');
   const drafts=[];
   for(const [motionHalf,plate] of halves.entries()){
    signal?.throwIfAborted();
    drafts.push(await renderSpriteSheet({...args,v2vItemId:input.v2vItemId,motionHalf,motionReference:asset(plate)},{signal}));
   }
   rendered=await assembleV2v(drafts,boxes,{signal});
   const {width,height}=pngSheetShape(rendered);
   need(width===2048&&height===2048,'NPC_SPRITESHEET_V2V_NORMALIZE_OUTPUT_INVALID');
  }else rendered=await renderSpriteSheet({...args,motionPrompt:input.motionPrompt},{signal});
  return checkpoint.put(claim,input,referenceSha256,rendered,signal);
 }});
}
