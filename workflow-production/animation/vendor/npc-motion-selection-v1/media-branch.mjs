/** Exact projection of Planner's selected NPC media branch, without side effects. */
import {canonical,sha,validateOneStop,isSelectionSchema,motionSelectionSlot,isPoseSelectionSchema,motionPoseRegistry,selectionSchemas,poseSelectionSchemas} from './envelope.mjs';
import {npcAnimationRegenerateType as regenerateType,npcAnimationRegenerateSchema as regenerateSchema,npcAnimationRegeneratePoseSchema as regeneratePoseSchema,npcAnimationRegenerateSchemas as regenerateSchemas,
 validateNpcAnimationRegenerate,validateNpcAnimationGenerate,animationForPreset,animationSources,animationSourceSlot,npcAnimationGenerateType as generateType,npcAnimationGenerateSchemas as generateSchemas} from './npc-animation-regenerate-envelope.mjs';
export {canonical,isSelectionSchema,selectionSchemas,poseSelectionSchemas,motionPoseRegistry,regenerateType,regenerateSchema,regeneratePoseSchema,regenerateSchemas,generateType,generateSchemas};
export const isRegenerateRun=(type,schema)=>(type===regenerateType&&regenerateSchemas.includes(schema))||(type===generateType&&generateSchemas.includes(schema));
export const isSelectedMediaRun=(type,schema)=>isRegenerateRun(type,schema)||type==='npc.workflow'&&isSelectionSchema(schema);

const id=/^request\.official\.[a-f0-9]{64}$/;
const keyPattern=/^(animation|frames)_motion_([a-f0-9]{16})_(n|ne|e|se|s|sw|w|nw)$/;
const pixelPattern=/^portrait_pixel_([a-z][a-z0-9-]*)_(reference|n|ne|e|se|s|sw|w|nw)$/;
const need=ok=>{if(!ok)throw Error('SELECTED_MOTION_TASK_BINDING');};

export function selectedMotionBranch(row,key){
 const found=keyPattern.exec(key),pixel=pixelPattern.exec(key);
 const regenerate=isRegenerateRun(row.request_type,row.schema_version);
 need((found||pixel&&!regenerate)&&row.project_id==='binari'&&isSelectedMediaRun(row.request_type,row.schema_version)&&
  row.state==='planned'&&row.reason===null&&typeof row.official_request_id==='string'&&id.test(row.official_request_id)&&
  Number.isSafeInteger(row.registered_at)&&row.registered_at>=0);
 const payload=JSON.parse(row.payload);
 need(payload.schemaVersion===row.schema_version&&
  (row.request_type===generateType?validateNpcAnimationGenerate(payload,row.project_id):regenerate?validateNpcAnimationRegenerate(payload,row.project_id):validateOneStop(payload,row.project_id))===row.payload&&
  sha(row.payload)===row.payload_sha256);
 const npcId=regenerate?payload.npcId:payload.character.npcId;
 const stableId=k=>'workflow.task.'+sha(canonical([row.official_request_id,k]));
 const task=(k,type,workerType,parent,input)=>({id:stableId(k),key:k,type,workerType,dependsOn:parent===null?null:stableId(parent),input});
 const poseSelection=isPoseSelectionSchema(row.schema_version);
 const requestedPoses=new Set(['idle',...(poseSelection?payload.motionSelection.map(r=>r.posePreset):[])]);
 const portraitDirection=(pose,direction)=>{
  const lane=motionPoseRegistry[pose];
  return task(lane.directionPrefix+direction,lane.directionType,'image','portrait_pixel_'+pose+'_reference',
   {npcId,direction,imageStyle:'pixel-sprite.v1'});
 };
 const portraitPixel=(pose,direction,parent)=>task('portrait_pixel_'+pose+'_'+(direction??'reference'),
  'npc.portrait-pixel','postprocess',parent.key,{npcId,posePreset:pose,direction});
 if(pixel){
  const pose=pixel[1],direction=pixel[2]==='reference'?null:pixel[2];
  need(requestedPoses.has(pose)&&Object.hasOwn(motionPoseRegistry,pose));
  const lane=motionPoseRegistry[pose];
  const parent=direction===null?task(lane.referenceKey,lane.referenceType,'image',lane.planKey,
   {npcId,imageStyle:'pixel-sprite.v1'}):portraitDirection(pose,direction);
  return {target:portraitPixel(pose,direction,parent),parent,payload};
 }
 const [,lane,slot,direction]=found;
 const s=payload.motionSelection.flatMap(x=>animationSources(payload).map(source=>({...x,source}))).filter(x=>motionSelectionSlot(animationSourceSlot(x.presetId,x.source))===slot);
 need(s.length===1);
 const {presetId:motion,posePreset,assetSetSha256,source}=s[0];
 const raw=regenerate?null:portraitDirection(poseSelection?posePreset:'idle',direction);
 const portrait=raw&&poseSelection?portraitPixel(posePreset,direction,raw):raw;
 const portraitKey=portrait?.key??null,animationKey='animation_motion_'+slot+'_'+direction;
 const pin=regenerate?payload.portrait:null;
 const sourcePortraitStage=pin?'portrait_expansion_'+pin.sourceId+'_'+direction+'_'+pin.officialRequestId+'_'+pin.sourceSha256:
  (poseSelection||row.schema_version===regeneratePoseSchema?motionPoseRegistry[posePreset].directionPrefix:'portrait_')+direction;
 const item=animationForPreset(payload,motion,source);
 const common={npcId,direction,motion,posePreset,assetSetSha256,...(item?{animation:item}:{})};
 const animation=task(animationKey,'npc.animation-native-png','animation',portraitKey,{...common,output:'native-png'});
 const frames=task('frames_motion_'+slot+'_'+direction,'npc.frames-postprocess','postprocess',animationKey,
  {...common,input:'native-png'});
 return {target:lane==='animation'?animation:frames,parent:lane==='animation'?portrait:animation,payload,sourcePortraitStage};
}

export function matchesMotionTask(row,task){
 return row?.task_id===task.id&&row.task_key===task.key&&row.task_type===task.type&&row.worker_type===task.workerType&&
  row.task_input===canonical(task.input)&&row.depends_on_task_id===task.dependsOn;
}
