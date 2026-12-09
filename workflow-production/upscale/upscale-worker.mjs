import {nextBackgroundPropAtlas,runBackgroundPropAtlas} from './background-prop-atlas-worker.mjs';
import {nextSprite,runSprite} from '../image/npc-spritesheet-tasks.mjs';
import {v2vSheetGeometry,pngSheetShape,verifyV2vRenderedSheet} from '../postprocess/npc-spritesheet-layout.mjs';
import {nextNpcStage,runNpcStage} from '../animation/npc-staged-animation.mjs';
import {acquireHostSlot} from '../animation/model-resource-slot.mjs';
import {nextNpcAnimationScale,runNpcAnimationScale} from '../animation/npc-animation-scale.mjs';
import {chooseCinematicSequence,executeCinematicSequence} from '../animation/cinematic-sequence-worker.mjs';
import {oldestRunnable} from '../animation/workflow-ready.mjs';

export async function runNpcSpriteSheetUpscale({renderNpc,signal,verifySheet=verifyV2vRenderedSheet,...options}){
 return runSprite({...options,stage:'upscale-sheet',signal,perform:async({input,claim,checkpoint,predecessor})=>{
  const frameCount=input.v2vFrameCount??16;
  try{const saved=await checkpoint.read(claim,input);await verifySheet(saved.raw,{signal,scale:2,frameCount});return saved.reference;}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const {raw,referenceSha256}=await checkpoint.read({...claim,taskId:predecessor.task_id},input,predecessor.result_ref);
  const {width,height}=v2vSheetGeometry(1,frameCount),shape=pngSheetShape(raw);
  if(shape.width!==width||shape.height!==height)throw Error('NPC_SPRITESHEET_V2V_BASE_GEOMETRY_INVALID');
  const [scaled]=await renderNpc({frames:[raw],width,height,outputWidth:width*2,outputHeight:height*2,signal});
  await verifySheet(scaled,{signal,scale:2,frameCount});
  return checkpoint.put(claim,input,referenceSha256,scaled,signal);
 }});
}

// One OS-held lease for the host, not a PID file that can become stale.
export const acquireUpscaleSlot=(port=18077)=>acquireHostSlot(port);

// This worker has no entry point for text-to-image, text-to-video, pixel polish,
// generic resize or general task execution.
export async function upscaleTick({dbPath,db,signal,model,sequence,npc,checkpointRoot,renderNpc,sprites,propAtlas,local,acquireResource,onUncertain,onIndependent},
 {nextStaged=nextNpcStage,nextSequence=chooseCinematicSequence,nextNpc=nextNpcAnimationScale,pick=oldestRunnable,
  executeSequence=executeCinematicSequence,executeNpc=runNpcAnimationScale,executeStaged=runNpcStage}={}){
 signal.throwIfAborted();
 const candidates=[];
 if(await sequence.readyUpscale(signal)){
  const selected=nextSequence(dbPath,{lane:'upscale',allowUpscale:true});
  if(selected)candidates.push({...selected,lane:'sequence'});
 }
 if(local){const staged=nextStaged(dbPath,'upscale');if(staged)candidates.push({...staged,lane:'staged-npc'});}
 if(await npc.ready(signal)){
  const selected=nextNpc(dbPath,'up');
  if(selected)candidates.push({...selected,lane:'npc'});
 }
 if(sprites&&await sprites.ready(signal)){
  const selected=sprites.next(dbPath);
  if(selected)candidates.push({...selected,lane:'sprite'});
 }
 if(renderNpc){const selected=nextSprite(dbPath,'upscale-sheet');if(selected)candidates.push({...selected,lane:'sprite-sheet'});}
 if(propAtlas){const selected=nextBackgroundPropAtlas(dbPath);if(selected)candidates.push({...selected,lane:'prop-atlas'});}
 const job=pick(dbPath,candidates)[0];
 if(!job)return {state:'idle'};
 const {lane,...claim}=job;
 let resource;
 // The dedicated worker is already a singleton (18077). A staged NPC
 // upscale with a completed predecessor never checks the animation lease,
 // the animation version or host memory. Other work retains its old fence.
 if(lane!=='staged-npc'&&acquireResource&&!(resource=await acquireResource()))return {state:'idle'};
 let uncertain=false;
 try{
  if(lane==='staged-npc')onIndependent?.(claim);
  const result=await executePicked(lane,claim);
  if(result.rendererStop==='unknown'){uncertain=true;await onUncertain?.();}
  return result;
 }finally{if(!uncertain)await resource?.release();}
 async function executePicked(lane,claim){

 if(lane==='prop-atlas')return runBackgroundPropAtlas({dbPath,...claim,signal,...propAtlas});
 if(lane==='sequence')return executeSequence(db,claim,signal,{checkpointRoot,lane:'upscale',ports:sequence,
  runUpscale:job=>model.render(job),probeUpscale:()=>model.probe()});
 if(lane==='staged-npc')return executeStaged({db,job:claim,stage:'upscale',render:renderNpc,local,signal});
 if(lane==='sprite-sheet')return runNpcSpriteSheetUpscale({dbPath,...claim,renderNpc,signal});
 if(lane==='sprite')return sprites.run({dbPath,...claim,renderNpc,signal});
 if(lane==='npc')return executeNpc({dbPath,...claim,mode:'up',ports:npc,render:renderNpc,signal});
 throw Error('UPSCALE_WORKER_TASK_LANE');
}
}
