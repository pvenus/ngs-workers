// Budget belongs to rendering, not queue admission, PDS reads or publication.
export const imageGenerationTimeoutMs=20*60_000;
export const imageGenerationTimeoutCode='WORKFLOW_IMAGE_GENERATION_TIMEOUT';
export function imageGenerationDeadline({timeoutMs=imageGenerationTimeoutMs,now=()=>performance.now()}={}){
 let deadline,expired=false;
 const reason=()=>Error(imageGenerationTimeoutCode);
 const wrap=(port,index=1,signalIsArgument=false)=>{
  if(typeof port!=='function')return port;
  return async (...args)=>{
   const settings=signalIsArgument?null:args[index];
   const parent=signalIsArgument?args[index]:settings?.signal;
   parent?.throwIfAborted();
   deadline??=now()+timeoutMs;
   const remaining=deadline-now();
   if(remaining<=0){expired=true;throw reason();}
   const controller=new AbortController();
   const abort=()=>controller.abort(parent.reason);
   parent?.addEventListener('abort',abort,{once:true});
   if(parent?.aborted)abort();
   const timer=setTimeout(()=>{expired=true;controller.abort(reason());},Math.ceil(remaining));
   let unsubscribe;
   const interrupted=new Promise((_,reject)=>{
    const fail=()=>reject(controller.signal.reason);
    controller.signal.addEventListener('abort',fail,{once:true});
    unsubscribe=()=>controller.signal.removeEventListener('abort',fail);
    if(controller.signal.aborted)fail();
   });
   args[index]=signalIsArgument?controller.signal:{...settings,signal:controller.signal};
   try{
    const result=await Promise.race([interrupted,Promise.resolve().then(()=>{
     controller.signal.throwIfAborted();
     return port(...args);
    })]);
    controller.signal.throwIfAborted();
    if(now()>=deadline){expired=true;throw reason();}
    return result;
   }finally{clearTimeout(timer);unsubscribe();parent?.removeEventListener('abort',abort);}
  };
 };
 return {wrap,expired:()=>expired};
}

export function buildImageGenerationPorts(options,budget){
 const ports={...options};
 for(const field of ['render','renderNpcDirectDesign','renderNeutral','renderProp','renderCinematicSource','renderBackgroundLayer','renderUiAsset','renderSpriteSheet','renderSpriteFrame']){
  if(typeof options[field]==='function')ports[field]=budget.wrap(options[field]);
 }
 if(options.renderProduction)ports.renderProduction=budget.wrap(options.renderProduction,3,true);
 if(options.adaptiveStages){
  const {source,plan,separate}=options.adaptiveStages;
  ports.adaptiveStages={...options.adaptiveStages,source:budget.wrap(source),
   plan:budget.wrap(plan,2),separate:budget.wrap(separate,2)};
 }
 return ports;
}
