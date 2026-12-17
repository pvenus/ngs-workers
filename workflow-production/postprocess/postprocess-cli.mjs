import {nextNpcDesignAlphaFromPath,runNpcDesignAlphaFromPath,npcDesignAlphaOperation,validNpcDirectDesignInput} from '../image/npc-direct-design-worker.mjs';
import {detectLostPortraitReadsFromPath} from '../image/portrait-read-owner.mjs';
import {createNpcOriginalFrame,npcDesignAlphaPorts} from './npc-design-alpha.mjs';
import {runNpcSpritePrepare} from '../image/npc-spritesheet-worker.mjs';
import {localPorts as spriteSourcePorts} from '../image/local-ports.mjs';
import {nextSpritePostprocess,runSpritePostprocess,spritePostprocessPorts,nextSpriteEdit,runSpriteEdit,spriteEditPorts} from './npc-spritesheet-postprocess.mjs';
import {nextNpcStage,runNpcStage,sweepNpcCheckpoints} from '../animation/npc-staged-animation.mjs';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {local} from '../animation/pds-http.mjs';
import {chooseCinematicSequence,executeCinematicSequence,cinematicSequencePorts} from '../animation/cinematic-sequence-worker.mjs';
import {createReferencePaletteCorrection} from './reference-palette-correction.mjs';
import {nextNpcAnimationScale,npcAnimationScalePorts,runNpcAnimationScale} from './npc-animation-scale.mjs';
import {createNpcAnimationDownscaler} from './npc-animation-scale-render.mjs';
import {recoverProductionReads} from './portrait-production-runner.mjs';
import {effectTrimPorts,nextEffectTrim,runEffectTrim} from './effect-silence-worker.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {assertDatabasePath,protectSchema} from './workflow-ready.mjs';
import {nextPostprocessFromPath,runPostprocessFromPath} from './postprocess-worker.mjs';
import {postprocessPorts} from './postprocess-ports.mjs';
import {createPostprocessRenderer} from './postprocess-provider.mjs';
import {probePresetEncoder} from './preset-video-artifact.mjs';
import {presetPostprocessPorts,fixedMotionHttp} from './preset-video-ports.mjs';
import {choosePresetPostprocess,runPresetPostprocessFromPath} from './preset-video-postprocess.mjs';
import {propStagePorts} from './prop-stage-ports.mjs';
import {createPropDerivationRenderer} from './prop-derivation-provider.mjs';
import {nextPropDerivationFromPath,runPropDerivationFromPath} from './prop-derivation-worker.mjs';
import {nextPropPackageFromPath,runPropPackageFromPath} from './prop-package-worker.mjs';

import {cinematicCropPorts,createCinematicCropRenderer,nextCinematicCrop,runCinematicCrop} from './cinematic-crop-worker.mjs';

export function parseArgs(args){
 const flags=['--run','--db','--config','--model-pins','--worker-source','--sam-source'];
 if(args.length!==11||args[0]!==flags[0]||!flags.slice(1).every((f,i)=>args[1+2*i]===f&&args[2+2*i]?.startsWith('/')))
  throw Error('POSTPROCESS_EXPLICIT_CONFIG_REQUIRED');
 return Object.fromEntries(['dbPath','configPath','modelPinsPath','workerSource','samSource'].map((k,i)=>[k,args[2+2*i]]));
}
// The standalone entry owns the contract check so its release refreshes when the
// shared image task signature changes. Audio and other lanes are not involved.
export function npcAlphaPropReferenceContract(){
 return validNpcDirectDesignInput({kind:'variant',intent:'Validate the NPC alpha handoff',
  npcId:'npc.design-alpha-contract',source:{id:'cutout-'+'a'.repeat(64),sha256:'b'.repeat(64)},
  propReference:{propId:'alpha-contract',revision:1,sha256:'c'.repeat(64),imageSha256:'d'.repeat(64)}});
}
async function main(){
 if(!npcAlphaPropReferenceContract())throw Error('NPC_DESIGN_ALPHA_PROP_REFERENCE_CONTRACT_OLD');
 const options=parseArgs(process.argv.slice(2));
 assertDatabasePath(options.dbPath);
 const db=new DatabaseSync(options.dbPath);
 protectSchema(db);db.exec('PRAGMA busy_timeout=5000');
 const sequence=cinematicSequencePorts(local),checkpointRoot=join(homedir(),'Workspaces','Workers','runtime','sequence-checkpoints');
 const pds=postprocessPorts(),presetPds=presetPostprocessPorts(),spritePds=spritePostprocessPorts(),spriteSource=spriteSourcePorts(),spriteEditPds=spriteEditPorts();
 const propPds=propStagePorts(),npcAlphaPds=npcDesignAlphaPorts();
 let frameNpcOriginal;
 void createNpcOriginalFrame(options).then(value=>{frameNpcOriginal=value;}).catch(()=>{
  frameNpcOriginal=async()=>{throw Error('NPC_DESIGN_FRAME_CONFIG');};
 });
 const cropPds=cinematicCropPorts(),effectPds=effectTrimPorts();
 const scalePds=npcAnimationScalePorts((path,{body,signal,maxJsonBytes,timeout})=>fixedMotionHttp(path,{
  body,signal,limit:maxJsonBytes,timeout,type:'application/json',
 }).then(bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))));
 let render,renderProp,renderCrop,renderScale,renderSequencePixel;
 void readFile(options.configPath,'utf8').then(raw=>{
  const python=JSON.parse(raw).FRAME_ALPHA_PYTHON;
  if(isAbsolute(python??''))renderSequencePixel=createReferencePaletteCorrection(python);
 }).catch(()=>{});
 void createNpcAnimationDownscaler(options.configPath).then(value=>{renderScale=value;}).catch(()=>{});
 void createCinematicCropRenderer(options).then(value=>{renderCrop=value;}).catch(()=>{});
 // The animation pipeline is independent of single-image NPC matting.
 void createPostprocessRenderer({...options,pds}).then(value=>{render=value;}).catch(()=>{});
 void createPropDerivationRenderer(options).then(value=>{renderProp=value;}).catch(()=>{});
 const stop=new AbortController();
 process.once('SIGINT',()=>stop.abort());process.once('SIGTERM',()=>stop.abort());
 let ready=false,heartbeatStarted=false,last,lastSweep=0;
 const pulse=async()=>{if(ready&&!stop.signal.aborted)await pds.heartbeat(stop.signal);};
 const timer=setInterval(()=>void pulse(),60000);timer.unref();
 try{
  while(!stop.signal.aborted){
   let result;
   try{
    if(Date.now()-lastSweep>=60_000){
     lastSweep=Date.now();
     recoverProductionReads(options.dbPath,'postprocess');
     for(const failure of detectLostPortraitReadsFromPath(options.dbPath,[npcDesignAlphaOperation],'postprocess'))
      console.log(JSON.stringify({service:'postprocess-worker',...failure}));
     await sweepNpcCheckpoints(db).catch(()=>console.error('NPC_CHECKPOINT_SWEEP_SKIPPED'));
    }
    const motionCheck=Promise.all([probePresetEncoder(),presetPds.ready(stop.signal)])
     .then(parts=>parts.every(Boolean));
    const [[frames,portraits],motion,props]=await Promise.all([
     render?Promise.all([pds.capability(),pds.capabilityPortrait()]):[false,false],motionCheck,renderProp?propPds.capabilities(stop.signal):null
    ]);
    const cropReady=Boolean(renderCrop)&&await cropPds.ready(stop.signal);
    const effectReady=await effectPds.ready(stop.signal);
    const scaleJob=renderScale&&!stop.signal.aborted?nextNpcAnimationScale(options.dbPath,'down'):null;
    const scaleReady=Boolean(scaleJob)&&await scalePds.ready(stop.signal);
    const finish=renderSequencePixel&&chooseCinematicSequence(options.dbPath,{lane:'finish'});
    const finishReady=Boolean(finish)&&await sequence.ready(stop.signal);
    const npcFinish=renderScale&&nextNpcStage(options.dbPath,'finish');
    const spriteEdit=nextSpriteEdit(options.dbPath);
    const spriteFinish=nextSpritePostprocess(options.dbPath,{scale:Boolean(renderScale)});
    const npcAlpha=frameNpcOriginal&&!stop.signal.aborted&&nextNpcDesignAlphaFromPath(options.dbPath);
    const npcAlphaReady=Boolean(npcAlpha)&&await npcAlphaPds.ready(stop.signal);
    ready=npcAlphaReady||frames||portraits||motion||Boolean(props)||cropReady||effectReady||scaleReady||finishReady||Boolean(npcFinish)||Boolean(spriteFinish)||Boolean(spriteEdit);
    if(ready&&!heartbeatStarted){heartbeatStarted=true;void pulse();}
    if(!ready)heartbeatStarted=false;
    const available=!stop.signal.aborted;
    const effect=available&&effectReady&&nextEffectTrim(options.dbPath);
    if(available&&npcAlphaReady)result=await runNpcDesignAlphaFromPath({...options,...npcAlpha,pds:npcAlphaPds,frameOriginal:frameNpcOriginal,signal:stop.signal});
    else if(effect)result=await runEffectTrim({...options,...effect,pds:effectPds,signal:stop.signal});
    else if(available&&spriteEdit)result=await runSpriteEdit({...options,...spriteEdit,pds:spriteEditPds,signal:stop.signal});
    else if(available&&spriteFinish?.stage==='prepare')result=await runNpcSpritePrepare({...options,...spriteFinish,pds:spriteSource,signal:stop.signal});
    else if(available&&spriteFinish)result=await runSpritePostprocess({...options,...spriteFinish,pds:spritePds,renderScale,signal:stop.signal});
    else if(available&&npcFinish)result=await runNpcStage({db,job:npcFinish,stage:'finish',local,signal:stop.signal,
     render:(out,presentation,signal)=>renderScale({...out,outputWidth:384,outputHeight:216,pixelPostprocess:presentation==='pixel',signal})});
    else if(available&&finishReady)result=await executeCinematicSequence(db,finish,stop.signal,{ports:sequence,checkpointRoot,lane:'finish',runPixelCorrection:renderSequencePixel});
    else{
     const target=available&&(frames||portraits)&&nextPostprocessFromPath(options.dbPath,{frames,portraits});
     const preset=available&&!target&&motion&&choosePresetPostprocess(options.dbPath);
     // A committed raw stage no longer needs the renderer's live admission
     // lease. These consumers still require exact same-run completed parents.
     const propMode={stillOnly:true,appendEnabled:Boolean(props)};
     const prop=available&&!target&&!preset&&props&&nextPropDerivationFromPath(options.dbPath,propMode);
     const pack=available&&!target&&!preset&&!prop&&props&&nextPropPackageFromPath(options.dbPath,propMode);
     const scale=available&&scaleReady&&scaleJob;
     const crop=available&&cropReady&&!target&&!preset&&nextCinematicCrop(options.dbPath);
     result=target?await runPostprocessFromPath({...options,...target,pds,render,signal:stop.signal}):
      preset?await runPresetPostprocessFromPath({...options,...preset,pds:presetPds,signal:stop.signal}):
      crop?await runCinematicCrop({...options,...crop,pds:cropPds,render:renderCrop,signal:stop.signal}):
      scale?await runNpcAnimationScale({...options,...scale,mode:'down',ports:scalePds,render:renderScale,signal:stop.signal}):
            prop?await runPropDerivationFromPath({...options,...prop,pds:propPds,render:renderProp,signal:stop.signal,...propMode}):
      pack?await runPropPackageFromPath({...options,...pack,pds:propPds,signal:stop.signal,...propMode}):
      {state:ready?'idle':'not_ready'};
    }
   }catch(e){
    const known=typeof e?.message==='string'&&/^NPC_DESIGN_(?:WORKFLOW_BINDING_INVALID|ALPHA_PREDECESSOR_CHANGED)$/.test(e.message);
    result={state:'blocked',code:known?e.message:'POSTPROCESS_EXACT_TASK_REJECTED'};
   }
   const {state,code,taskId,phase,httpStatus,cause,firstHttpStatus,firstCause,reconciled}=result;
   const line=JSON.stringify({service:'postprocess-worker',state,code,taskId,phase,httpStatus,cause,firstHttpStatus,firstCause,reconciled});
   if(last!==line){console.log(line);last=line;}
   if(!stop.signal.aborted)await delay(1000,undefined,{signal:stop.signal}).catch(e=>{if(e.name!=='AbortError')throw e;});
  }
 }finally{clearInterval(timer);db.close();}
}
if(import.meta.url===new URL(process.argv[1],'file:').href)main().catch(()=>{console.error('POSTPROCESS_START_FAILED');process.exitCode=1;});
