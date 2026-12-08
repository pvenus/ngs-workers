import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {hex,need,validRawPng} from './npc-spritesheet-checkpoint.mjs';
import {prepareV2vBaseHalves,pngSheetShape,verifyV2vRenderedHalf} from '../postprocess/npc-spritesheet-layout.mjs';
import {nextSprite,runSprite,halfStageFor,nextSpriteHalf} from './npc-spritesheet-tasks.mjs';
export {npcSpritesheetOperation,npcSpriteHalfOperation,spriteDirections} from './npc-spritesheet-tasks.mjs';
export const nextNpcSpritesheetFromPath=dbPath=>nextSprite(dbPath);
export const nextNpcSpriteHalfFromPath=dbPath=>nextSpriteHalf(dbPath);
const asset=bytes=>{const sha256=sha(bytes);return {assetId:sha256+'.png',sha256,base64:bytes.toString('base64')};};
async function readSpriteBasis(pds,claim,input,signal){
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
  return {reference,referenceSha256,ref,v2vFrames};
}
export async function runNpcSpritesheetFromPath({pds,renderSpriteSheet,signal,...options}){
 return runSprite({...options,signal,perform:async({input,claim,checkpoint})=>{
  try{return (await checkpoint.read(claim,input)).reference;}catch(error){if(error.code!=='ENOENT')throw error;}
  const {reference,referenceSha256,ref}=await readSpriteBasis(pds,claim,input,signal);
  const raw=await renderSpriteSheet({npcId:input.npcId,direction:input.direction,referenceDirection:reference.direction,
   variant:input.variant,reference:asset(ref),motionPrompt:input.motionPrompt},{signal});
  return checkpoint.put(claim,input,referenceSha256,raw,signal);
 }});
}
export async function runNpcSpritePrepare({pds,packV2v=prepareV2vBaseHalves,signal,...options}){
 return runSprite({...options,stage:'prepare',signal,perform:async({input,claim,checkpoint})=>{
   try{return (await checkpoint.readPrepare(claim,input)).reference;}catch(error){if(error.code!=='ENOENT')throw error;}
   const {ref,v2vFrames}=await readSpriteBasis(pds,claim,input,signal);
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
   const prepared=await packV2v(frames,{signal});
   return checkpoint.putPrepare(claim,input,{portrait:ref,...prepared},signal);
 }});
}
export async function runNpcSpriteHalf({renderSpriteSheet,verifyHalf=verifyV2vRenderedHalf,signal,...options}){
 const stage=halfStageFor(options.officialRequestId,options.taskId);
 need(stage==='front'||stage==='back','NPC_SPRITESHEET_HALF_TASK_INVALID');
 return runSprite({...options,stage,signal,perform:async({input,common,claim,checkpoint,predecessor})=>{
  const prepareRef=predecessor.result_ref;
  const pinned=await checkpoint.readPrepare({...claim,taskId:predecessor.task_id},common,prepareRef);
  try{return (await checkpoint.readHalf(claim,input,undefined,prepareRef,pinned.referenceSha256)).reference;}
  catch(error){if(error.code!=='ENOENT')throw error;}
  let raw;
  try{
   raw=await renderSpriteSheet({npcId:input.npcId,direction:input.direction,variant:input.variant,referenceDirection:'center',
    reference:asset(pinned.portrait),v2vItemId:input.v2vItemId,motionHalf:input.motionHalf==='front'?0:1,
    motionReference:asset(pinned[input.motionHalf])},{signal});
   const {width,height}=pngSheetShape(raw);
   need(width>=4&&height>=2,'NPC_SPRITESHEET_HALF_LAYOUT_INVALID');
   await verifyHalf(raw,{signal});
  }catch(error){
   if(['WORKFLOW_IMAGE_OUTPUT_INVALID','NPC_SPRITESHEET_PNG_INVALID','NPC_SPRITESHEET_PNG_SIZE_INVALID',
       'NPC_SPRITESHEET_HALF_LAYOUT_INVALID','NPC_SPRITESHEET_HALF_DECODE_INVALID'].includes(error?.message)||
       /^NPC_SPRITESHEET_HALF_CELL_[1-8]_ALPHA_INVALID$/u.test(error?.message??''))error.blockReason='output_unverified';
   throw error; // Preserve the exact provider failure and its sanitized blocked reason.
  }
  return checkpoint.putHalf(claim,input,{raw,prepareRef,referenceSha256:pinned.referenceSha256},signal);
 }});
}
