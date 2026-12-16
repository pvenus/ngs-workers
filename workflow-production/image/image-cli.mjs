import {recoverNpcDesignPublications} from './npc-direct-design-worker.mjs';
import {createAdaptiveBackgroundImageStages} from './adaptive-background-stages.mjs';
import {adaptiveBackgroundPorts,configureAdaptiveSeparation} from './adaptive-background-ports.mjs';
import {startBackgroundLayerRuntimeProof,startAdaptiveBackgroundRuntimeProof} from './background-layer-runtime-proof.mjs';
import {accessSync,constants} from 'node:fs';
import {backgroundLayerOperation} from './background-layer-worker.mjs';
import {spriteRedrawOperation} from './npc-spritesheet-frame-redraw.mjs';
import {npcSpritesheetOperation} from './npc-spritesheet-worker.mjs';
import {startSpriteSheetReadiness} from './npc-spritesheet-ready.mjs';
import {productionPorts,recoverProductionReads} from './portrait-production-runner.mjs';
import {productionImageRenderer} from './portrait-production-render.mjs';
import {createImageSlot,imageSlotIdentity} from './image-slot.mjs';
import {detectLostPortraitReadsFromPath} from './portrait-read-owner.mjs';
import {imageOperations} from './worker.mjs';
import {propBaseOperations} from './prop-base-worker.mjs';
import {sourceType,uiOperations} from './cinematic-source-worker.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {localPorts} from './local-ports.mjs';
import {imageTick,parseImageArgs,startImageHeartbeat,imageHealth} from './image-runner.mjs';
import {withPlanningSnapshot} from './planning-folders.mjs';
import {closeImageCodexSession,createPortraitRenderer,createNpcDirectDesignRenderer,createNeutralReferenceRenderer,createPropImageRenderer,createCinematicSourceRenderer,createBackgroundLayerRenderer,createUiAssetRenderer,createNpcSpritesheetRenderer,createNpcSpriteFrameRenderer,probePortraitRenderer} from './portrait-renderer.mjs';

let workspace,spriteReady,layerProof,lastNpcPublicationSweep=0;
try{
 const settings=parseImageArgs(process.argv.slice(2));
 const {slot,serverName}=imageSlotIdentity(process.env.WORKFLOW_IMAGE_WORKER_SLOT);
 if(settings.mode==='run'){
  workspace=createImageSlot(slot);
  spriteReady=startSpriteSheetReadiness(workspace.root);
  if(process.env.NGS_BACKGROUND_LAYER_WORKFLOW!=='0'){
   try{accessSync('/opt/homebrew/bin/ffmpeg',constants.X_OK);layerProof=startBackgroundLayerRuntimeProof(workspace.root,'image');}catch{}
  }
  process.env.TMPDIR=workspace.tmp;
  console.log(JSON.stringify({service:serverName,state:'started',pid:process.pid}));
 }
 const stop=new AbortController(),drain=new AbortController();
 const signal=stop.signal,admissionSignal=drain.signal;
 const stopOrDrain=()=>{if(settings.mode==='run')drain.abort();else stop.abort();};
 process.on('SIGINT',stopOrDrain);process.on('SIGTERM',stopOrDrain);
 const pds=localPorts(),providerReady=()=>probePortraitRenderer();
 const adaptiveSeparate=configureAdaptiveSeparation();
 const adaptiveProof=workspace?.root&&await adaptiveSeparate?.ready()?startAdaptiveBackgroundRuntimeProof(workspace.root):null;
 adaptiveProof?.setReady(true);
 if(adaptiveProof)process.once('exit',()=>adaptiveProof.close());
 const adaptivePorts=adaptiveSeparate?adaptiveBackgroundPorts():undefined;
 const adaptiveStages=adaptiveSeparate?{...createAdaptiveBackgroundImageStages(),separate:adaptiveSeparate}:undefined;
 let renderPort,npcDirectDesignPort,neutralRenderPort,propRenderPort,cinematicSourcePort,uiAssetPort,spriteSheetPort,spriteFramePort,backgroundLayerPort,last;
 const heartbeat=startImageHeartbeat({pds,signal,serverName});
 const onHealth=ready=>{heartbeat.setReady(ready);spriteReady?.setReady(ready&&!admissionSignal.aborted);layerProof?.setReady(ready&&!admissionSignal.aborted);};
 const render=(...args)=>(renderPort??=createPortraitRenderer())(...args);
 const renderNpcDirectDesign=(...args)=>(npcDirectDesignPort??=createNpcDirectDesignRenderer())(...args);
 const productionPds=productionPorts(),renderProduction=productionImageRenderer(render);
 const renderNeutral=(...args)=>(neutralRenderPort??=createNeutralReferenceRenderer())(...args);
 const renderProp=(...args)=>(propRenderPort??=createPropImageRenderer())(...args);
 const renderCinematicSource=(...args)=>(cinematicSourcePort??=createCinematicSourceRenderer())(...args);
 const renderSpriteSheet=(...args)=>(spriteSheetPort??=createNpcSpritesheetRenderer())(...args);
 const renderSpriteFrame=(...args)=>(spriteFramePort??=createNpcSpriteFrameRenderer())(...args);
 const renderBackgroundLayer=(...args)=>(backgroundLayerPort??=createBackgroundLayerRenderer())(...args);
 const renderUiAsset=(...args)=>(uiAssetPort??=createUiAssetRenderer())(...args);
 const onPhase=phase=>console.error(JSON.stringify({service:serverName,phase}));
 do{
  let result;
  let release;
  try{
   release=workspace?.tryEnter();
   if(workspace&&!release){
    const health=await imageHealth({...settings,pds,providerReady,signal});onHealth(health.ready===true);
    result={state:health.ready?'draining':'not_ready',...(health.code?{code:health.code}:{})};
   }else{
   if(settings.mode==='run'&&!admissionSignal.aborted)recoverProductionReads(settings.dbPath,'image');
   if(settings.mode==='run'&&!admissionSignal.aborted&&Date.now()-lastNpcPublicationSweep>=60_000){
    lastNpcPublicationSweep=Date.now();
    for(const recovery of await recoverNpcDesignPublications({dbPath:settings.dbPath,pds,signal:admissionSignal}))
     console.log(JSON.stringify({service:serverName,...recovery}));
   }
   if(settings.mode==='run'&&!admissionSignal.aborted)for(const failure of detectLostPortraitReadsFromPath(settings.dbPath,[...imageOperations,npcSpritesheetOperation,spriteRedrawOperation,sourceType,backgroundLayerOperation,...Object.keys(propBaseOperations),...uiOperations]))
    console.log(JSON.stringify({service:serverName,...failure}));
   result=await imageTick({...settings,pds,adaptivePorts,adaptiveStages,productionPds,renderProduction,providerReady,render,renderNpcDirectDesign,renderNeutral,renderProp,renderCinematicSource,renderBackgroundLayer,renderUiAsset,renderSpriteSheet,renderSpriteFrame,withPlanningSnapshot,signal,admissionSignal,onPhase,onHealth});
   }
  }
  catch{onHealth(false);result={state:'not_ready',code:'IMAGE_WORKER_OPERATION_FAILED'};}finally{release?.();}
  const line=JSON.stringify({service:serverName,...result});
  if(last!==line||settings.mode==='execute'){console.log(line);last=line;}
  if(settings.mode==='execute'){if(result.state!=='completed')process.exitCode=1;break;}
  if(!signal.aborted&&!admissionSignal.aborted)await delay(settings.mode==='run'?5000:60000,undefined,{signal:AbortSignal.any([signal,admissionSignal])}).catch(e=>{if(e.name!=='AbortError')throw e;});
 }while(!signal.aborted&&!admissionSignal.aborted);
 heartbeat.close();
}catch{
 console.error('IMAGE_WORKER_OPERATION_FAILED');
 process.exitCode=1;
}

finally{layerProof?.close();spriteReady?.close();closeImageCodexSession();workspace?.cleanup();}
