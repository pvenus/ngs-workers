import {createHash} from 'node:crypto';
import {npcDirectPngShape,npcDirectPropReferenceLimit} from './npc-direct-image.mjs';
import {fitSpriteFrameCanvas} from './npc-sprite-frame-canvas.mjs';
import {spriteRedrawPromptValid} from './npc-spritesheet-frame-redraw.mjs';
import {backgroundQhdBytes,resizeBackgroundQhd} from './background-qhd.mjs';
import {prepareBackgroundPropSheet} from './background-prop-sheet.mjs';
import {lockVisionLayerAlpha} from './background-vision-layer-alpha.mjs';
import {cropLayerAspect} from './background-layer-aspect.mjs';
import {validCinematicSourceRenderInput,validBackgroundRenderInput,validSpiritualDesign,sourceGeometry,uiPng,validUiRenderInput} from './cinematic-source-worker.mjs';
/** Explicit runner for one original portrait, using the pinned legacy native provider. */
import {createCodexSessionClient} from './codex-session-client.mjs';
import {constants} from 'node:fs';
import {access,lstat,realpath} from 'node:fs/promises';
import {isAbsolute,normalize} from 'node:path';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {preparePropImageInput,propImageRequestSchema,propDesignContextSchema} from './prop-image-design.mjs';

const helper=new URL('./portrait-native.py',import.meta.url);
const python='/opt/homebrew/bin/python3.12';
const maxPNG=8*1024*1024, maxPayload=192*1024;
const signature=Buffer.from('89504e470d0a1a0a','hex');
const fail=code=>Error(code);
export const nativePortraitExitCode=status=>({
 21:'WORKFLOW_IMAGE_TRANSPARENCY_REJECTED',
 22:'WORKFLOW_IMAGE_CLI_OUTCOME_UNCONFIRMED',
 23:'WORKFLOW_IMAGE_CLI_PROCESS_FAILED',
 24:'WORKFLOW_IMAGE_CLI_RESPONSE_INVALID',
 25:'WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED',
 26:'WORKFLOW_IMAGE_CLI_RESULT_REJECTED',
}[status]??'WORKFLOW_IMAGE_NATIVE_UNCONFIRMED');


function options({hostConfig=process.env.WORKFLOW_IMAGE_HOST_CONFIG,hostConfigSha256=process.env.WORKFLOW_IMAGE_HOST_CONFIG_SHA256,
 pythonPath=python}={}){
 if(typeof hostConfig!=='string'||!isAbsolute(hostConfig)||normalize(hostConfig)!==hostConfig||
    typeof hostConfigSha256!=='string'||!/^[a-f0-9]{64}$/.test(hostConfigSha256)||
    typeof pythonPath!=='string'||!isAbsolute(pythonPath))throw fail('WORKFLOW_IMAGE_HOST_BINDING_REQUIRED');
 return {hostConfig,hostConfigSha256,pythonPath};
}

// The production worker has one immutable host binding. Scope is replaced
// only for locally injected alternate bindings (e.g. verification fixtures).
let bridge, key;
export function closeImageCodexSession(){bridge?.close();bridge=key=undefined;}
async function call({hostConfig,hostConfigSha256,pythonPath},mode,payload,signal){
 if(signal?.aborted)throw fail('WORKFLOW_IMAGE_CANCELLED');
 const st=await lstat(hostConfig);
 if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||
    await realpath(hostConfig)!==hostConfig)throw fail('WORKFLOW_IMAGE_HOST_CONFIG_UNTRUSTED');
 await access(pythonPath,constants.X_OK);
 const identity=JSON.stringify([pythonPath,hostConfig,hostConfigSha256]);
 if(key!==identity){
  closeImageCodexSession();
  bridge=createCodexSessionClient({script:helper,python:pythonPath,args:[hostConfig,hostConfigSha256]});
  key=identity;
 }
 let result;
 try{
  result=await bridge.call({mode,data:mode==='probe'?null:JSON.parse(payload)},
    {signal,timeoutMs:mode==='probe'?15000:1_220_000,maxReply:['render-background-source','render-background-layer'].includes(mode)?24*1024*1024:12*1024*1024});
 }catch(error){
  throw fail(error.message==='cancelled'?'WORKFLOW_IMAGE_CANCELLED':error.message==='timeout'
   ?'WORKFLOW_IMAGE_NATIVE_TIMEOUT':'WORKFLOW_IMAGE_NATIVE_UNCONFIRMED');
 }
 if(result?.code!==0){
  const error=fail(nativePortraitExitCode(result?.code));
  if(result?.code===25){
   error.blockReason=result.blockReason;
   if(mode==='render-background-layer'&&result.blockReason==='source_conflict')
    error.blockPrompt=result.blockPrompt;
  }
  throw error;
 }
 if(mode==='check-background-separation'){
  if(!['present','absent','uncertain'].includes(result.architecture)||
    result.originalSha256!==JSON.parse(payload).originalSha256)throw fail('BACKGROUND_ARCHITECTURE_CHECK_INVALID');
  if(!Array.isArray(result.subjects)||result.subjects.length>8||
    result.architecture==='absent'&&result.subjects.length)throw fail('BACKGROUND_ARCHITECTURE_CHECK_INVALID');
  return {decision:result.architecture,subjects:result.subjects};
 }
 if(mode==='plan-background-decomposition'){
  if(result.plan?.schemaVersion!=='ngs.background-layer-semantic-plan.v1'||
     result.plan.originalSha256!==JSON.parse(payload).originalSha256||!Array.isArray(result.plan.parts))throw fail('BACKGROUND_ADAPTIVE_PLAN_INVALID');
  return result.plan;
 }
 if(typeof result.base64!=='string')throw fail('WORKFLOW_IMAGE_OUTPUT_INVALID');
 const raw=Buffer.from(result.base64,'base64');
 if(raw.length>(mode==='probe'?3:['render-background-source','render-background-layer'].includes(mode)?backgroundQhdBytes:maxPNG))throw fail('WORKFLOW_IMAGE_OUTPUT_INVALID');
 return raw;
}

export async function probePortraitRenderer(config){
 try{return (await call(options(config),'probe',Buffer.alloc(0))).equals(Buffer.from('ok\n'));}
 catch{return false;}
}

export const neutralReferenceKind='motion-neutral-2d.v1';
export function createNeutralReferenceRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  if(!exact(input,['referenceKind'])||input.referenceKind!==neutralReferenceKind)
   throw fail('WORKFLOW_IMAGE_NEUTRAL_REFERENCE_INVALID');
  const png=await call(pinned,'render-neutral',Buffer.from(JSON.stringify(input)),signal);
  if(!png.subarray(0,8).equals(signature))throw fail('WORKFLOW_IMAGE_OUTPUT_INVALID');
  return png;
 };
}

export function createPropImageRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  const green=input!=null&&Object.hasOwn(input,'background');
  const hasReference=input!=null&&Object.hasOwn(input,'reference');
  const hasProfile=input!=null&&Object.hasOwn(input,'presentationProfile');
  const ref=input?.reference, paired=Object.hasOwn(input??{},'environmentReference');
  const environment=Object.hasOwn(input??{},'referenceKind'),additional=Object.hasOwn(input??{},'additionalReference');
  const validImage=row=>exact(row,['assetId','sha256','base64'])&&
      typeof row.sha256==='string'&&/^[a-f0-9]{64}$/u.test(row.sha256)&&row.assetId===row.sha256+'.png'&&
      typeof row.base64==='string'&&row.base64.length>0&&row.base64.length<=Math.ceil(8*1024*1024/3)*4;
  const square=input?.background==='transparent-square';
  const pixelSource=green&&input?.presentationProfile==='spirit-v2'&&input.lane==='pixel'&&hasReference;
  if(!exact(input,['projectId','propId','state','lane','intent','sources','contextSha256',...(green?['background']:[]),...(hasReference?['reference']:[]),...(hasProfile?['presentationProfile']:[]),...(environment?['referenceKind']:[]),...(paired?['environmentReference']:[]),...(additional?['additionalReference']:[])])||
     (additional&&(!square||!hasReference||paired||environment||!validImage(input.additionalReference)))||
     (paired&&(!green||!hasReference||environment||input.lane!=='detail'||!validImage(input.environmentReference)))||
     (environment&&(!hasReference||input.referenceKind!=='environment'||input.lane!=='detail'))||
     (hasProfile&&(!green||!['spirit-v1','spirit-v2'].includes(input.presentationProfile)))||
     (hasReference&&(!green||!exact(ref,['assetId','sha256','base64'])||
      typeof ref.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(ref.sha256)||ref.assetId!==ref.sha256+'.png'||
      typeof ref.base64!=='string'||!ref.base64.length||ref.base64.length>Math.ceil(8*1024*1024/3)*4))||
     (green&&(!(square&&!hasProfile&&input.lane==='detail'||input.background==='green-screen.v1')||input.state!=='base'||input.lane!=='detail'&&!pixelSource)))throw fail('PROP_IMAGE_INPUT_INVALID');
  const {sources,contextSha256,background,reference,presentationProfile,referenceKind,environmentReference,additionalReference,...request}=input;
  preparePropImageInput({...request,schemaVersion:propImageRequestSchema,designContextSha256:contextSha256},
   {schemaVersion:propDesignContextSchema,projectId:input.projectId,sources,contextSha256},
   {formalBase:input.state==='base'&&(input.lane==='detail'||pixelSource)});
  const wire=Buffer.from(JSON.stringify(input));
  if(Buffer.byteLength(JSON.stringify({...input,reference:undefined,environmentReference:undefined,additionalReference:undefined}))>maxPayload||wire.length>12*1024*1024)
   throw fail('WORKFLOW_IMAGE_INPUT_TOO_LARGE');
  const raw=await call(pinned,'render-prop',wire,signal);
  if(!raw.subarray(0,8).equals(signature)||(green&&raw.length<57))
   throw fail('WORKFLOW_PROP_BASE_PNG_SIGNATURE');
  if(green&&!square&&(raw.readUInt32BE(16)!==1536||raw.readUInt32BE(20)!==1024))
   throw fail('WORKFLOW_PROP_BASE_PNG_CANVAS');
  if(green&&(raw[24]!==8||raw[25]!==(square?6:2)))throw fail('WORKFLOW_PROP_BASE_PNG_COLOR');
  if(square&&Math.min(raw.readUInt32BE(16),raw.readUInt32BE(20))<1024)throw fail('WORKFLOW_PROP_BASE_PNG_TOO_SMALL');
  return raw;
 };
}

export function createNpcDirectDesignRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  const {kind,intent,masterMarkdown,source,propReference}=input??{};
  const withProp=Object.hasOwn(input??{},'propReference');
  if(!exact(input,['kind','intent','masterMarkdown',...(Object.hasOwn(input??{},'source')?['source']:[]),...(withProp?['propReference']:[])])||
     (withProp&&(kind!=='variant'||!Buffer.isBuffer(propReference)))||
     !['original','variant','portrait'].includes(kind)||
     (kind==='original'?source!==undefined:!Buffer.isBuffer(source))||
     ![intent,masterMarkdown].every(t=>typeof t==='string'&&t.isWellFormed()&&t.trim())||
     Buffer.byteLength(intent)>12000||Buffer.byteLength(masterMarkdown)>128*1024)throw fail('NPC_DESIGN_RENDER_INPUT_INVALID');
  const pin=(image,byteLimit)=>{
   npcDirectPngShape(image,byteLimit);
   const sha256=createHash('sha256').update(image).digest('hex');
   return {assetId:sha256+'.png',sha256,base64:image.toString('base64')};
  };
  const reference=source?pin(source):null;
  const raw=await call(pinned,'render-npc-direct-design',Buffer.from(JSON.stringify({
   kind,intent,masterMarkdown,...(reference?{reference}:{}),
   ...(withProp?{propReference:pin(propReference,npcDirectPropReferenceLimit)}:{})
  })),signal);
  npcDirectPngShape(raw);
  if(source&&raw.equals(source))throw fail('NPC_DESIGN_RENDER_UNCHANGED');
  return raw;
 };
}

export function createPortraitRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  const modern=input!=null&&(Object.hasOwn(input,'artDirection')||Object.hasOwn(input,'poseDirection'));
  const base=modern?['character','artDirection','poseDirection']:['character','intent','sourceRefs','planningContent','conceptSources'];
  const ref=input?.reference;
  const direction=input?.direction;
  const styled=input!=null&&(Object.hasOwn(input,'imageStyle')||Object.hasOwn(input,'posePreset'));
  const prodPixel=modern&&input.imageStyle==='production-pixel.v1';
  const eight=modern&&(input.imageStyle==='original-eight-way.v1'||prodPixel)&&Boolean(direction)&&
   /^(?:standard-(?:representative|idle|combat)|named-[a-z0-9][a-z0-9_-]{0,47})$/u.test(input.posePreset)&&
   /^request\.official\.[a-f0-9]{64}$/u.test(input.generationId);
  if(!exact(input,[...base,...(eight?['generationId']:[]),...(ref?['reference']:[]),...(direction?['direction']:[]),...(styled?['imageStyle','posePreset']:[])])||
     (styled&&(!ref||!(input.imageStyle==='pixel-sprite.v1'&&['idle','combat'].includes(input.posePreset)||
      input.imageStyle==='original-portrait.v1'&&input.posePreset==='combat'&&!direction||
      modern&&input.imageStyle==='named-portrait'&&/^[a-z0-9][a-z0-9_-]{0,47}$/u.test(input.posePreset)&&!direction||eight)))||
     (direction&&(!ref||!['n','ne','e','se','s','sw','w','nw',...(prodPixel?['center']:[])].includes(direction)))||
     (ref&&(!exact(ref,['assetId','sha256','base64'])||typeof ref.base64!=='string'||!(/^[a-f0-9]{64}$/).test(ref.sha256)||ref.assetId!==ref.sha256+'.png'))||
     !exact(input.character,['npcId','slug','name','role','actId','chapterId'])||
     (modern?
      [input.artDirection,input.poseDirection].some(text=>typeof text!=='string'||!text.trim()):
      (typeof input.intent!=='string'||!Array.isArray(input.sourceRefs)||
       typeof input.planningContent!=='string'||!input.planningContent.trim()||
       !input.conceptSources||!Array.isArray(input.conceptSources.files))))throw fail('WORKFLOW_IMAGE_INPUT_INVALID');
  const payload=Buffer.from(JSON.stringify(input));
  if(Buffer.byteLength(JSON.stringify({...input,reference:undefined}))>maxPayload||payload.length>12*1024*1024)throw fail('WORKFLOW_IMAGE_INPUT_TOO_LARGE');
  const raw=await call(pinned,'render',payload,signal);
  if(!raw.subarray(0,8).equals(signature))throw fail('WORKFLOW_IMAGE_OUTPUT_INVALID');
  return raw;
 };
}


export function createNpcSpritesheetRenderer(config){
 const pinned=options(config), directions=['n','ne','e','se','s','sw','w','nw'];
 return async (input,{signal}={})=>{
  const v2v=Object.hasOwn(input??{},'v2vItemId');
  const validRef=ref=>exact(ref,['assetId','sha256','base64'])&&typeof ref.sha256==='string'&&/^[a-f0-9]{64}$/u.test(ref.sha256)&&
   ref.assetId===ref.sha256+'.png'&&typeof ref.base64==='string'&&ref.base64.length<=Math.ceil(maxPNG/3)*4;
  if(!exact(input,['npcId','direction','referenceDirection','variant','reference',...(v2v?['v2vItemId','motionReference','v2vFrameCount']:['motionPrompt'])])||
     typeof input.npcId!=='string'||!/^(?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u.test(input.npcId)||
     !directions.includes(input.direction)||!validRef(input.reference)||
     (v2v?typeof input.v2vItemId!=='string'||!input.v2vItemId||input.referenceDirection!=='center'||input.variant!=='quarter'||!validRef(input.motionReference)||![9,12,16].includes(input.v2vFrameCount):
       typeof input.motionPrompt!=='string'||!input.motionPrompt.isWellFormed()||!input.motionPrompt.trim()||input.motionPrompt.length>1000||Buffer.byteLength(input.motionPrompt)>2000||
       !directions.includes(input.referenceDirection)||
       input.direction!==input.referenceDirection&&!(input.direction==='e'&&input.referenceDirection==='se')&&!(input.direction==='w'&&input.referenceDirection==='sw')||
       !['quarter','pixel'].includes(input.variant)))
   throw fail('WORKFLOW_IMAGE_SPRITESHEET_INPUT_INVALID');
  const raw=await call(pinned,'render-npc-spritesheet',Buffer.from(JSON.stringify(input)),signal);
  if(!raw.subarray(0,8).equals(signature))throw fail('WORKFLOW_IMAGE_OUTPUT_INVALID');
  return raw;
 };
}

export function createNpcSpriteFrameRenderer(config){
 const pinned=options(config);
 const validRef=ref=>exact(ref,['assetId','sha256','base64'])&&typeof ref.sha256==='string'&&/^[a-f0-9]{64}$/u.test(ref.sha256)&&
  ref.assetId===ref.sha256+'.png'&&typeof ref.base64==='string'&&ref.base64.length<=Math.ceil(maxPNG/3)*4;
 return async (input,{signal}={})=>{
  if(!exact(input,['motionPrompt','variant','width','height','current','previous'])||
    !spriteRedrawPromptValid(input.motionPrompt)||!['quarter','pixel'].includes(input.variant)||
    ![input.width,input.height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1024)||
    !validRef(input.current)||input.previous!==null&&!validRef(input.previous))
   throw fail('WORKFLOW_IMAGE_SPRITE_FRAME_INPUT_INVALID');
  const raw=await call(pinned,'render-npc-spritesheet-frame-redraw',Buffer.from(JSON.stringify(input)),signal);
  return fitSpriteFrameCanvas(raw,{width:input.width,height:input.height,variant:input.variant,signal});
 };
}

export function createCinematicSourceRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  const {reference,cinematic,backgroundStage,spiritual,backgroundWorkflow,...scene}=input??{};
  const background=validBackgroundRenderInput(scene);
  const staged=Object.hasOwn(input??{},'backgroundStage');
  if(Object.hasOwn(input??{},'backgroundWorkflow')&&
    (backgroundWorkflow!=='vision'||!['original','spiritual'].includes(backgroundStage)))
   throw fail('BACKGROUND_RENDER_STAGE_INVALID');
  if(staged&&(!background||!['original','spiritual','pixel'].includes(backgroundStage)||cinematic||
    (backgroundStage==='spiritual'?!validSpiritualDesign(spiritual):spiritual!==undefined)||
    (backgroundStage!=='original'&&!reference))||!staged&&spiritual!==undefined)throw fail('BACKGROUND_RENDER_STAGE_INVALID');
  if(reference&&(!background||cinematic||!exact(reference,['assetId','sha256','base64'])||
    !/^[a-f0-9]{64}$/u.test(reference.sha256)||reference.assetId!==reference.sha256+'.png'||
    typeof reference.base64!=='string'||reference.base64.length>Math.ceil(backgroundQhdBytes/3)*4))
   throw fail('BACKGROUND_REFERENCE_INVALID');
  if(cinematic&&(!background||!validCinematicSourceRenderInput({title:scene.title,prompt:'Cinematic environment',design:cinematic})))
   throw fail('BACKGROUND_CINEMATIC_DESIGN_INVALID');
  if(!background&&!validCinematicSourceRenderInput(input))throw fail('CINEMATIC_SOURCE_INPUT_INVALID');
  const raw=await call(pinned,background?'render-background-source':'render-cinematic-source',Buffer.from(JSON.stringify(input)),signal);
  // The replica contract requires all background draft objects to share the
  // neutral QHD storage canvas. No pixel-specific filter is applied here.
  const output=background?await resizeBackgroundQhd(raw,{providerRounding:true,signal}):raw;
  sourceGeometry(output,{background});
  return output;
 };
}

export function createUiAssetRenderer(config){
 const pinned=options(config);
 return async (input,{signal}={})=>{
  if(!validUiRenderInput(input))throw fail('UI_ASSET_INPUT_INVALID');
  return uiPng(await call(pinned,'render-ui-asset',Buffer.from(JSON.stringify(input)),signal));
 };
}

export function createBackgroundLayerRenderer(config){
 const pinned=options(config);
 return async (input,{signal,onSeparationPhase}={})=>{
  let payload=Buffer.from(JSON.stringify(input));
  if(onSeparationPhase){
   await onSeparationPhase('separation_preflight');
   const {decision,subjects}=await call(pinned,'check-background-separation',payload,signal);
   if(decision==='absent')return {skipped:input.wholePlate==='whole-props'?'no_props':input.splitRole.endsWith('-props')?'no_architecture':'no_nature',originalSha256:input.originalSha256};
   await onSeparationPhase('separation_render');
   payload=Buffer.from(JSON.stringify({...input,separationSubjects:subjects}));
  }
  const raw=await call(pinned,'render-background-layer',payload,signal);
  // Final far assets keep the provider's exact PNG bytes and dimensions.
  if(input.farPanorama)return raw;
  if(input.propSheet)return prepareBackgroundPropSheet(raw,{signal});
  const preserveAlpha=!['original','far'].includes(input.role);
  const normalized=await (input.aspectRatio?cropLayerAspect(raw,{ratio:input.aspectRatio,anchor:input.role==='near'?'bottom':'center',preserveAlpha,signal}):
   resizeBackgroundQhd(raw,{providerRounding:true,preserveAlpha,signal}));
  if(input.visionRole&&preserveAlpha)return lockVisionLayerAlpha(Buffer.from(input.reference.base64,'base64'),normalized,{signal});
  return normalized;
 };
}

export function createBackgroundDecompositionPlanner(config){
 const pinned=options(config);
 return async (input,{signal}={})=>call(pinned,'plan-background-decomposition',Buffer.from(JSON.stringify(input)),signal);
}
