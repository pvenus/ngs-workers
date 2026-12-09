import {backgroundPropAtlasPorts} from './background-prop-atlas-worker.mjs';
import {createBackgroundPropAtlasRenderer} from './background-prop-atlas-render.mjs';
import {tryModelResourceSlot} from '../animation/model-resource-slot.mjs';
import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {local} from '../animation/pds-http.mjs';
import {confirmBindingPath,defaultPropBinding,cinematicUpscaleReadiness} from '../animation/prop-animation-readiness.mjs';
import {readWanI2VBinding} from '../animation/i2v-wan.mjs';
import {createSeedVR2Upscaler,backgroundUpscaleModel} from './seedvr2-upscale.mjs';
import {createNpcAnimationUpscaler} from './npc-animation-scale-render.mjs';
import {cinematicSequencePorts} from '../animation/cinematic-sequence-worker.mjs';
import {npcAnimationScalePorts} from '../animation/npc-animation-scale.mjs';
import {assertDatabasePath,protectSchema} from '../animation/workflow-ready.mjs';
import {createNpcSpriteUpscale} from './npc-spritesheet-upscale.mjs';
import {acquireUpscaleSlot,upscaleTick} from './upscale-worker.mjs';

async function main(){
 const [mode,flag,dbPath]=process.argv.slice(2);
 if(mode!=='--run'||flag!=='--db'||process.argv.length!==5||!isAbsolute(dbPath??''))throw Error('UPSCALE_WORKER_CONFIGURATION');
 assertDatabasePath(dbPath);
 const stop=new AbortController(),{signal}=stop;
 for(const signame of ['SIGINT','SIGTERM'])process.once(signame,()=>stop.abort());
 const slot=await acquireUpscaleSlot();
 let db,readiness,refresh,heartbeat;
 try{
  const bindingPath=process.env.WORKFLOW_I2V_A14B_BINDING??defaultPropBinding;
  if(!isAbsolute(bindingPath))throw Error('UPSCALE_BINDING_INVALID');
  if(!process.env.WORKFLOW_I2V_A14B_BINDING)await confirmBindingPath(bindingPath);
  const binding=await readWanI2VBinding(bindingPath);
  const modelsRoot=process.env.WORKFLOW_SEEDVR2_MODELS_ROOT??join(homedir(),'Workspaces','Workers','runtime','seedvr2-fp16-staging','models');
  const model=createSeedVR2Upscaler({binding:{modelsRoot,comfyRoot:binding.comfyRoot,python:binding.python}});
  const renderNpc=createNpcAnimationUpscaler(binding.python,job=>model.render(job));
  let ownershipUncertain=false;
  const propAtlas={ports:backgroundPropAtlasPorts(local),render:createBackgroundPropAtlasRenderer(job=>model.render(job))};
  const sprites=createNpcSpriteUpscale({call:local});
  const sequence=cinematicSequencePorts(local),npc=npcAnimationScalePorts(local);
  db=new DatabaseSync(dbPath);protectSchema(db);db.exec('PRAGMA busy_timeout=5000');
  readiness=cinematicUpscaleReadiness({assertKnown:()=>{if(ownershipUncertain)throw Error('UPSCALE_OWNERSHIP_UNCONFIRMED');},path:process.env.WORKFLOW_CINEMATIC_SEQUENCE_UPSCALE_READY_FILE,
   probe:async()=>{await model.probe();return {ready:true,model:backgroundUpscaleModel};}});
  const ping=()=>readiness.ready()&&!signal.aborted&&void local('/api/service-heartbeat',{body:{serverName:'upscale-worker'},port:8090,signal}).catch(()=>{});
  heartbeat=setInterval(ping,60_000);heartbeat.unref();ping();
  refresh=setInterval(()=>{if(!signal.aborted)void readiness.refresh();},30_000);refresh.unref();
  await readiness.refresh();ping();
  const checkpointRoot=join(homedir(),'Workspaces','Workers','runtime','sequence-checkpoints');
  while(!signal.aborted){
   let idle=true;
   if(!ownershipUncertain&&readiness.ready()){
    try{
     const result=await upscaleTick({dbPath,db,signal,model,sequence,npc,checkpointRoot,renderNpc,sprites,propAtlas,local,acquireResource:tryModelResourceSlot,
      onIndependent:job=>console.log(JSON.stringify({state:'gpu_independent',lane:'npc-upscale',taskId:job.taskId})),
      onUncertain:async()=>{ownershipUncertain=true;await readiness.invalidate();}});
     idle=result.state==='idle'||result.state==='stale';
     if(!idle)console.log(JSON.stringify(result));
     if(result.rendererStop==='unknown')idle=true;
    }catch(e){if(!signal.aborted)console.error(JSON.stringify({state:'not_ready',code:'UPSCALE_TASK_CHECK_FAILED'}));}
   }
   if(idle)await delay(5000,undefined,{signal}).catch(e=>{if(!signal.aborted)throw e;});
  }
 }finally{
  clearInterval(refresh);clearInterval(heartbeat);await readiness?.stop();
  db?.close();await slot.release();
 }
}
main().catch(error=>{console.error(JSON.stringify({state:'not_ready',code:/^[A-Z0-9_]+$/.test(error?.message??'')?error.message:'UPSCALE_WORKER_UNAVAILABLE'}));process.exitCode=1;});
