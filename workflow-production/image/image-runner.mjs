import {imageGenerationDeadline,buildImageGenerationPorts,imageGenerationTimeoutCode} from './generation-deadline.mjs';
import {npcDirectDesignOperation,nextNpcDirectDesignFromPath,runNpcDirectDesignFromPath} from './npc-direct-design-worker.mjs';
import {adaptiveBackgroundOperations,nextAdaptiveBackgroundImage,runAdaptiveBackgroundImage} from './adaptive-background-runner.mjs';
import {backgroundLayerOperation,nextBackgroundLayerImage,runBackgroundLayerImage} from './background-layer-worker.mjs';
import {spriteRedrawOperation,nextSpriteRedraw,runSpriteRedraw} from './npc-spritesheet-frame-redraw.mjs';
import {npcSpritesheetOperation,nextNpcSpritesheetFromPath,runNpcSpritesheetFromPath,npcSpriteSheetOperation,nextNpcSpriteSheetFromPath,runNpcSpriteSheet} from './npc-spritesheet-worker.mjs';
import {productionType} from './portrait-production-contract.mjs';
import {nextProduction,runProduction} from './portrait-production-runner.mjs';
import {oldestRunnable} from './workflow-ready.mjs';
import {sourceType,backgroundVisionOriginalOperation,backgroundVisionSpiritualOperation,nextCinematicSourceFromPath,runCinematicSourceFromPath,uiOperations,runUiAssetFromPath} from './cinematic-source-worker.mjs';
import {propBaseOperations,nextPropBaseFromPath,runPropBaseFromPath} from './prop-base-worker.mjs';
import {propImageOperation,nextPropImageFromPath,runPropImageFromPath} from './prop-image-worker.mjs';
import {PORTRAIT,imageOperations,portraitCandidatesFromPath,probePresetDatabase,runPortraitFromPath} from './worker.mjs';
import {motionImageOperation,nextMotionImageFromPath,runMotionImageFromPath} from './motion-neutral-reference.mjs';

export function parseImageArgs(args){
 let operation;
 if(args.at(-2)==='--operation'&&[...imageOperations,...adaptiveBackgroundOperations,backgroundLayerOperation,motionImageOperation,npcDirectDesignOperation,npcSpritesheetOperation,npcSpriteSheetOperation,spriteRedrawOperation,propImageOperation,sourceType,backgroundVisionOriginalOperation,backgroundVisionSpiritualOperation,...Object.keys(propBaseOperations),...uiOperations].includes(args.at(-1))){
  operation=args.at(-1);args=args.slice(0,-2);
 }
 if(args.length>=3&&args[1]==='--db'&&args[2].startsWith('/')){
  const [mode,,dbPath]=args;
  if(args.length===3&&operation===undefined&&['--run','--watch'].includes(mode))return {mode:mode.slice(2),dbPath};
  if(args.length===7&&mode==='--execute'&&args[3]==='--official-request-id'&&/^request\.official\.[a-f0-9]{64}$/.test(args[4])&&
     args[5]==='--task-id'&&/^workflow\.task\.[a-f0-9]{64}$/.test(args[6]))
   return {mode:'execute',dbPath,officialRequestId:args[4],taskId:args[6],...(operation?{operation}:{})};
 }
 throw Error('IMAGE_WORKER_EXPLICIT_MODE_REQUIRED');
}

export async function imageHealth({dbPath,pds,adaptivePorts,providerReady,signal,operation=PORTRAIT,probe=probePresetDatabase}){
 if(signal?.aborted)return {ready:false,code:'IMAGE_WORKER_STOPPING'};
 try{if(probe(dbPath)!==true)return {ready:false,code:'IMAGE_WORKER_DATABASE_UNAVAILABLE'};}
 catch{return {ready:false,code:'IMAGE_WORKER_DATABASE_UNAVAILABLE'};}
 try{if(await providerReady()!==true)return {ready:false,code:'IMAGE_WORKER_PROVIDER_UNAVAILABLE'};}
 catch{return {ready:false,code:'IMAGE_WORKER_PROVIDER_UNAVAILABLE'};}
 if(adaptiveBackgroundOperations.includes(operation)){if(await adaptivePorts?.ready(signal)!==true)return {ready:false,code:'IMAGE_WORKER_PDS_UNAVAILABLE'};}
 else if(!await pds.capability(signal,operation))return {ready:false,code:'IMAGE_WORKER_PDS_UNAVAILABLE'};
 return {ready:true};
}

export function selectImageTasks(dbPath){
 const production=nextProduction(dbPath,'image');
 const motion=nextMotionImageFromPath(dbPath),npcSpritesheet=nextNpcSpritesheetFromPath(dbPath),npcSpriteSheet=nextNpcSpriteSheetFromPath(dbPath);
 const prop=nextPropImageFromPath(dbPath),redraw=nextSpriteRedraw(dbPath);
 const adaptive=nextAdaptiveBackgroundImage(dbPath),directNpc=nextNpcDirectDesignFromPath(dbPath);
 const source=nextCinematicSourceFromPath(dbPath),layer=nextBackgroundLayerImage(dbPath);
 const chain=[backgroundVisionOriginalOperation,backgroundVisionSpiritualOperation,...uiOperations].map(operation=>{const row=nextCinematicSourceFromPath(dbPath,operation);return row&&{...row,operation};});
 return oldestRunnable(dbPath,[...portraitCandidatesFromPath(dbPath),production&&{...production,operation:productionType},
  redraw&&{...redraw,operation:spriteRedrawOperation},npcSpritesheet&&{...npcSpritesheet,operation:npcSpritesheetOperation},npcSpriteSheet&&{...npcSpriteSheet,operation:npcSpriteSheetOperation},motion&&{...motion,operation:motionImageOperation},prop&&{...prop,operation:propImageOperation},
  directNpc&&{...directNpc,operation:npcDirectDesignOperation},nextPropBaseFromPath(dbPath),...chain,adaptive,layer&&{...layer,operation:backgroundLayerOperation},source&&{...source,operation:sourceType}]);
}
const dispatchImage=options=>options.operation===npcDirectDesignOperation?runNpcDirectDesignFromPath(options):adaptiveBackgroundOperations.includes(options.operation)?runAdaptiveBackgroundImage(options):options.operation===backgroundLayerOperation?runBackgroundLayerImage(options):options.operation===spriteRedrawOperation?runSpriteRedraw(options):options.operation===npcSpritesheetOperation?runNpcSpritesheetFromPath(options):options.operation===npcSpriteSheetOperation?runNpcSpriteSheet(options):options.operation===productionType?runProduction({...options,lane:'image',pds:options.productionPds,render:options.renderProduction}):uiOperations.includes(options.operation)?runUiAssetFromPath(options):[sourceType,backgroundVisionOriginalOperation,backgroundVisionSpiritualOperation].includes(options.operation)?runCinematicSourceFromPath(options):Object.hasOwn(propBaseOperations,options.operation)?runPropBaseFromPath(options):options.operation===propImageOperation?runPropImageFromPath(options):options.operation===motionImageOperation?runMotionImageFromPath(options):runPortraitFromPath(options);

async function executeImage(options){
 const budget=imageGenerationDeadline();
 const result=await dispatchImage(buildImageGenerationPorts(options,budget));
 return budget.expired()&&result?.state==='failed'?{...result,code:imageGenerationTimeoutCode}:result;
}

/** At most one claimed image task per tick; bypasses lost claims, never reclaims running rows. */
export async function imageTick(options,{select=selectImageTasks,execute=executeImage,check=imageHealth}={}){
 const {mode,dbPath,signal,admissionSignal,onHealth}=options;
 const stopping=()=>signal?.aborted||admissionSignal?.aborted;
 if(stopping())return {state:'stopping'};
 const health=await check(options);
 if(stopping())return {state:'stopping'};
 try{onHealth?.(health.ready===true);}catch{/* health observation cannot change eligibility */}
 if(!health.ready)return {state:'not_ready',code:health.code};
 if(mode==='watch')return {state:'ready'};
 if(mode==='execute')return execute(options);
 if(mode!=='run')throw Error('IMAGE_WORKER_EXPLICIT_MODE_REQUIRED');
 const skipped=new Set();
 for(let attempt=0;attempt<16;attempt++){
  const choice=select(dbPath);
  const targets=Array.isArray(choice)?choice:[choice].filter(Boolean);
  let current;
  for(const target of targets){
   if(skipped.has(target.taskId))continue;
   if(adaptiveBackgroundOperations.includes(target.operation)){if(await options.adaptivePorts?.ready(signal)!==true)continue;}
   else if(target.operation===productionType){if(!await options.productionPds?.ready(signal))continue;}
   else if(target.operation&&target.operation!==PORTRAIT&&!await options.pds.capability(signal,target.operation))continue;
   if(stopping())return {state:'stopping'};
   current=target;break;
  }
  if(!current)return targets.some(t=>!skipped.has(t.taskId))?
   {state:'not_ready',code:'IMAGE_WORKER_STAGE_PDS_UNAVAILABLE'}:{state:'idle'};
  const result=await execute({...options,...current});
  if(result.state!=='not_claimable')return result;
  // A lost claim is not a failure. Refresh because the winner may have
  // removed the previous per-operation head from the eligible rows.
  skipped.add(current.taskId);
 }
 return {state:'idle'};
}

/** Keep OPS liveness independent of a long asynchronous renderer call. */
export function startImageHeartbeat({pds,signal,serverName='image-worker',intervalMs=60000}){
 let ready=false,inFlight=false,stopped=false;
 const pulse=async()=>{
  if(!ready||inFlight||stopped||signal?.aborted)return;
  inFlight=true;
  try{await pds.heartbeat(signal,serverName);}catch{/* next regular tick may report */}
  finally{inFlight=false;}
 };
 const timer=setInterval(pulse,intervalMs);timer.unref();
 return {
  setReady(now){const recovered=now===true&&!ready;ready=now===true;if(recovered)void pulse();},
  close(){stopped=true;clearInterval(timer);},
 };
}
