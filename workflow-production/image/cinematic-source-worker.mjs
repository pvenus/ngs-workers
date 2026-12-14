import {eightType,eightSchema,eightInputs,eightInput,eightRef,validateEight} from './portrait-eight-contract.mjs';
import {namedPortraitType,namedPortraitAddSchema,namedPortraitTask,namedPortraitInput,namedPortraitAddFields,namedPortraitWorkerKey,namedPortraitRef} from './named-portrait-contract.mjs';
import {backgroundQhdBytes,isBackgroundStill} from './background-qhd.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
/** Official cinematic source lane. Native ImageGen output, no video generation. */
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {settleFailure} from './failure-state.mjs';
import {finishPortraitRead,hasPortraitReadOwner} from './portrait-read-owner.mjs';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {exact} from './vendor/planner-f24d23a/planner.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,oldestRunnable} from './workflow-ready.mjs';
import {nextWorkflowTaskFromPath,markWorkflowTaskFailed} from './workflow-ready.mjs';

export const sourceType='cinematic.source.generate',sourceSchema='ngs.cinematic-source-generate.v1';
export const sourceKey='cinematic_source_generate';
const projectId='binari',workerType='image',inputKeys=['title','prompt'];
export const backgroundCineOperation='background.pixel.workflow.cinematic';
export const backgroundOriginalOperation='background.pixel.workflow.original';
export const backgroundSpiritualOperation='background.pixel.workflow.spiritual';
export const backgroundVisionOriginalOperation='background.vision.workflow.original';
export const backgroundVisionSpiritualOperation='background.vision.workflow.spiritual';
const backgroundVisionType='background.vision.workflow',backgroundVisionSchema='ngs.background-vision-workflow.v1';
export const backgroundDraftOperation='background.pixel.workflow.draft';
const backgroundChainType='background.pixel.workflow',backgroundChainSchema='ngs.background-pixel-workflow.v1';
const chainKeys=['background_cinematic_source','background_pixel_generate','background_pixel_postprocess'];
const chainV2Schema='ngs.background-pixel-workflow.v2';
const chainV2Keys=['background_original','background_spiritual',chainKeys[1],chainKeys[2]];
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v);
const uiGen='ui.asset.generate';
export const uiOperations=Object.freeze([uiGen]);
const uiDesignId='category.add.4573d0a2e2c659fc0bba561ba5774ac8';
const uiInputKeys=['kind','title','prompt'];
const uiInput=v=>exact(v,uiInputKeys)&&['logo','button'].includes(v.kind)&&validText(v.title,120,480)&&validText(v.prompt,2000,4000);
const uiDesign=d=>exact(d,['categoryId','sha256','markdown'])&&d.categoryId===uiDesignId&&
 typeof d.markdown==='string'&&d.markdown.startsWith('# UI 디자인\n')&&Buffer.byteLength(d.markdown)<=24000&&
 validText(d.markdown.trim(),12000,24000)&&d.sha256===sha(d.markdown);
export const validUiRenderInput=v=>{
 if(!v||typeof v!=='object')return false;
 const {design,...input}=v;
 return uiInput(input)&&uiDesign(design);
};
export function uiPng(raw){
 require(Buffer.isBuffer(raw)&&raw.length>=57&&raw.length<=8*1024*1024&&
   raw.subarray(0,16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452','hex'))&&
   raw[24]===8&&raw[25]===6&&raw[26]===0&&raw[27]===0&&raw[28]===0&&
   [raw.readUInt32BE(16),raw.readUInt32BE(20)].every(n=>n>0&&n<=4096),'UI_ASSET_PNG_INVALID');
 return raw;
}
const sourceProfiles=Object.freeze({
 [eightType]:{type:eightType,schema:eightSchema,eight:true},
 [namedPortraitType]:{type:namedPortraitType,schema:namedPortraitAddSchema,key:namedPortraitTask,named:true},
 [uiGen]:{type:uiGen,schema:'ngs.ui-asset-generate.v1',key:'ui_asset_generate',ui:true},
 [sourceType]:{type:sourceType,schema:sourceSchema,key:sourceKey,collection:'sources'},
 [backgroundCineOperation]:{type:backgroundChainType,schema:backgroundChainSchema,key:chainKeys[0],collection:'backgrounds',chain:1},
 [backgroundOriginalOperation]:{type:backgroundChainType,schema:chainV2Schema,key:chainV2Keys[0],collection:'backgrounds',v2:'original'},
 [backgroundSpiritualOperation]:{type:backgroundChainType,schema:chainV2Schema,key:chainV2Keys[1],collection:'backgrounds',v2:'spiritual'},
 [backgroundVisionOriginalOperation]:{type:backgroundVisionType,schema:backgroundVisionSchema,key:chainV2Keys[0],collection:'backgrounds',v2:'original',vision:true},
 [backgroundVisionSpiritualOperation]:{type:backgroundVisionType,schema:backgroundVisionSchema,key:chainV2Keys[1],collection:'backgrounds',v2:'spiritual',vision:true},
 [backgroundDraftOperation]:{type:backgroundChainType,schema:backgroundChainSchema,key:chainKeys[1],collection:'backgrounds',chain:2},
});
const backgroundLims={title:120,timeOfDay:80,season:80,mood:160,color:120,location:160,requirements:900,additionalNotes:900};
const backgroundLabels={timeOfDay:'시간대',season:'계절',mood:'분위기',color:'주조색',location:'장소',requirements:'필수 요청 사항',additionalNotes:'추가 요청 사항'};
export function backgroundStagePrompt(input,stage){
 if(Object.hasOwn(input,'spiritualRequirements')){
  if(stage==='spiritual')return '영적 시야 필수 요청 사항: '+input.spiritualRequirements;
  if(stage==='pixel')return 'Convert the attached ordinary background to pixel art without changing its content.';
 }
 return Object.entries(backgroundLabels).flatMap(([key,label])=>input[key]?[label+': '+input[key]]:[]).join('\n');
}
const validBackground=v=>exact(v,[...Object.keys(backgroundLims),...(Object.hasOwn(v??{},'spiritualRequirements')?['spiritualRequirements']:[])])&&
 (!Object.hasOwn(v,'spiritualRequirements')||validText(v.spiritualRequirements,900,3600))&&Object.entries(backgroundLims)
 .every(([k,n])=>k==='additionalNotes'&&v[k]===''||validText(v[k],n,n*4));
export const backgroundDesignId='category.add.22ea3e79a6d349534c5b92d939b34c30';
const backgroundDesignTitle='배경 디자인 설계';
const commonIds=['visualStyle','visualProhibitions'];
const commonSchemas=['ngs.character-style-contract.v1','ngs.character-style-constraints.v1'];

const official=id=>typeof id==='string'&&id.length===81&&/^request\.official\.[a-f0-9]{64}$/u.test(id);
const validText=(v,points,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.isWellFormed()&&Array.from(v).length<=points&&Buffer.byteLength(v)<=max&&
 !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(v)&&!(/\bembedding:/iu.test(v));
const npcId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(v);
const beatId=v=>typeof v==='string'&&/^[a-z][a-z0-9_-]{0,63}$/u.test(v);
const refImageLimit=5*1024*1024,refTotalLimit=22*1024*1024;
const pinnedCinematicMaxImages=12;
const pinnedCinematicKinds={'background-composite':'background',prop:'prop',portrait:'character','story-direction':'story-direction'};
const cinematicImageHash=pin=>pin.kind==='prop'?pin.assetSha256:pin.sha256;
const revision=v=>Number.isSafeInteger(v)&&v>=1;
const validCinematicImagePin=p=>{
 if(p?.kind==='story-direction')return exact(p,['kind','storyOwnerId','officialRequestId','sha256'])&&
  official(p.storyOwnerId)&&official(p.officialRequestId)&&p.storyOwnerId!==p.officialRequestId&&digest(p.sha256);
 if(p?.kind==='background-composite')return exact(p,['kind','bundleId','revision','officialRequestId','sha256'])&&
  typeof p.bundleId==='string'&&/^background[.]layers[.][a-f0-9]{64}$/u.test(p.bundleId)&&revision(p.revision)&&official(p.officialRequestId)&&digest(p.sha256);
 if(p?.kind==='prop')return exact(p,['kind','propId','revision','sha256','assetSha256'])&&
  typeof p.propId==='string'&&p.propId.length>=2&&p.propId.length<=80&&/^[a-z0-9]+(?:[-._][a-z0-9]+)*$/u.test(p.propId)&&
  revision(p.revision)&&digest(p.sha256)&&digest(p.assetSha256);
 if(p?.kind==='portrait')return exact(p,['kind','npcId','posePreset','sha256'])&&
  npcId(p.npcId)&&typeof p.posePreset==='string'&&/^(?:representative|idle|combat|named-[a-z0-9][a-z0-9_-]{0,47})$/u.test(p.posePreset)&&digest(p.sha256);
 return false;
};
const contextText=(v,bytes,{empty=false}={})=>typeof v==='string'&&v.isWellFormed()&&Buffer.byteLength(v)<=bytes&&
 (empty||v.trim().length>0)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v);
export function validCinematicReferences(v){
 const ordered=Object.hasOwn(v??{},'images');
 return exact(v,['backgroundSha256','characters','story',...(ordered?['images']:[])])&&
  (v.backgroundSha256===null||digest(v.backgroundSha256))&&
  Array.isArray(v.characters)&&v.characters.length<=4&&
  v.characters.every(c=>exact(c,['npcId','portraitSha256'])&&npcId(c.npcId)&&digest(c.portraitSha256))&&
  new Set(v.characters.map(c=>c.npcId)).size===v.characters.length&&
  (v.story===null||exact(v.story,['storyId','revision','beatIds'])&&official(v.story.storyId)&&
    Number.isSafeInteger(v.story.revision)&&v.story.revision>=1&&Array.isArray(v.story.beatIds)&&
    v.story.beatIds.length<=24&&v.story.beatIds.every(beatId)&&new Set(v.story.beatIds).size===v.story.beatIds.length)&&
  (!ordered||v.backgroundSha256===null&&v.characters.length===0&&v.story!==null&&v.story.beatIds.length===1&&
   Array.isArray(v.images)&&v.images.length>0&&v.images.length<=pinnedCinematicMaxImages&&v.images.every(validCinematicImagePin)&&
   (!v.images.some(p=>p.kind==='story-direction')||v.images.length===1&&v.images[0].storyOwnerId!==v.story.storyId)&&
   new Set(v.images.map(cinematicImageHash)).size===v.images.length)&&
  Boolean(v.backgroundSha256||v.characters.length||v.story);
}
export function validCinematicReferenceContext(refs,v){
 if(!validCinematicReferences(refs)||!exact(v,['images','story','characters'])||!Array.isArray(v.images)||
    !Array.isArray(v.characters)||v.characters.length!==refs.characters.length||
    !v.characters.every((c,i)=>exact(c,['npcId','name','planning'])&&c.npcId===refs.characters[i].npcId&&
      contextText(c.name,480)&&contextText(c.planning,16*1024,{empty:true})))return false;
 const ordered=Object.hasOwn(refs,'images');
 const expected=ordered?refs.images.map(pin=>[pinnedCinematicKinds[pin.kind],cinematicImageHash(pin),pin.kind==='background-composite']):[...(refs.backgroundSha256?[['background',refs.backgroundSha256]]:[]),...refs.characters.map(c=>['character',c.portraitSha256])];
 if(v.images.length!==expected.length)return false;
 let total=0;
 const actualHashes=new Set();
 for(const [i,image] of v.images.entries()){
  const [kind,hash,composite]=expected[i];
  const byteLimit=kind==='story-direction'?8*1024*1024:refImageLimit;
  if(!exact(image,['kind','sha256','base64','label',...(composite?['sourceSha256']:[])])||image.kind!==kind||
     !digest(image.sha256)||(composite?image.sourceSha256!==hash:image.sha256!==hash)||actualHashes.has(image.sha256)||
     !contextText(image.label,ordered?1024:480)||typeof image.base64!=='string'||image.base64.length>4*Math.ceil(byteLimit/3))return false;
  const raw=Buffer.from(image.base64,'base64');
  total+=raw.length;
  if(raw.length<33||raw.length>byteLimit||total>refTotalLimit||
     !raw.subarray(0,8).equals(signature)||raw.readUInt32BE(8)!==13||raw.toString('ascii',12,16)!=='IHDR'||
     raw.toString('base64')!==image.base64||sha(raw)!==image.sha256)return false;
  actualHashes.add(image.sha256);
 }
 if(refs.story===null)return v.story===null;
 const casting=v.story?.casting;
 const chapter=casting==='uncast'||casting==='referenced';
 if(ordered&&refs.images[0].kind==='story-direction'&&v.story?.parentStoryId!==refs.images[0].storyOwnerId||
    ordered&&casting!=='referenced'||
    casting==='referenced'&&!ordered||
    chapter&&(refs.story.beatIds.length!==1||!official(v.story.parentStoryId)||v.story.parentStoryId===refs.story.storyId||
      casting==='uncast'&&expected.length))return false;
 if(!exact(v.story,['title','beats',...(chapter?['casting','parentStoryId']:[])])||!contextText(v.story.title,480)||!Array.isArray(v.story.beats)||
    v.story.beats.length<1||v.story.beats.length>128||
    !v.story.beats.every(b=>exact(b,['id','kind','roleId','text','direction'])&&beatId(b.id)&&
        contextText(b.direction,b.id==='chapter-source'&&chapter?40*1024:4000)&&(b.kind==='dialogue'?beatId(b.roleId)&&contextText(b.text,16000):
          ['direction','cinematic'].includes(b.kind)&&b.roleId===null&&b.text===''))||
    Buffer.byteLength(JSON.stringify(v.story))>42*1024)return false;
 const ids=new Set(v.story.beats.map(b=>b.id));
 return ids.size===v.story.beats.length&&(!refs.story.beatIds.length||
    ids.size===refs.story.beatIds.length&&refs.story.beatIds.every(id=>ids.has(id)));
}
export const validCinematicSource=v=>{
 const hasReferences=Object.hasOwn(v??{},'references');
 return exact(v,[...inputKeys,...(hasReferences?['references']:[])])&&
  validText(v.title,120,480)&&validText(v.prompt,2000,4000)&&(!hasReferences||validCinematicReferences(v.references));
};
export const cinematicDesignId='category.add.ab33d46cb2f60e8467b4a3a37db9ca3d';
const cinematicDesignTitle='시네마틱 영상 디자인';
const cinematicDesignGroup='group.art-design';
// The canonical Binari Filex namespace stores the game's legacy Master Concept project key.
const masterConceptProjectId='ProjectBS';
function validCinematicDesign(d,background=false){
 const id=background?backgroundDesignId:cinematicDesignId,title=background?backgroundDesignTitle:cinematicDesignTitle;
 return exact(d,['categoryId','sha256','markdown'])&&d.categoryId===id&&
  typeof d.markdown==='string'&&d.markdown.length>0&&validText(d.markdown.trim(),12000,24000)&&
  Buffer.byteLength(d.markdown)<=24000&&d.markdown.startsWith('# '+title+'\n')&&
  d.sha256===sha(d.markdown);
}
export const backgroundSpiritualDesignId='category.add.a0e8220bcf67b2be3252ecd122ec299b';
const spiritualTitle='영적 시야 배경 디자인';
const validSpiritualDesign=d=>exact(d,['categoryId','sha256','markdown'])&&d.categoryId===backgroundSpiritualDesignId&&
 typeof d.markdown==='string'&&d.markdown.startsWith('# '+spiritualTitle+'\n')&&validText(d.markdown.trim(),12000,24000)&&d.sha256===sha(d.markdown);
export function selectSpiritualDesign(snapshot){
 const flat=snapshot?.schemaVersion==='ngs.concept-reference.v1';
 const doc=snapshot?.document,groups=doc?.hierarchy?.groups,archived=flat?[]:doc?.hierarchy?.archivedCategoryIds,marker=backgroundSpiritualDesignId;
 const sections=doc?.sections?.filter(s=>s?.id===marker);
 const group=groups?.filter(g=>g.id===cinematicDesignGroup);
 const heading=sections?.[0],md=heading?.fields?.[0]?.value;
 const result={categoryId:marker,markdown:md,sha256:typeof md==='string'?sha(md):null};
 require(doc?.projectId===masterConceptProjectId&&sections?.length===1&&(flat||(group?.length===1&&group[0]?.categoryIds?.includes(marker)))&&
  Array.isArray(archived)&&!archived.includes(marker)&&heading.title===spiritualTitle&&heading.fields.length===1&&
  heading.fields[0].id==='content'&&validSpiritualDesign(result),'BACKGROUND_SPIRITUAL_DESIGN_UNAVAILABLE');
 return result;
}
export {validSpiritualDesign};
export function selectCinematicDesign(snapshot,background=false,forBackgroundSource=false){
 const id=background?backgroundDesignId:cinematicDesignId,title=background?backgroundDesignTitle:cinematicDesignTitle;
 const flat=snapshot?.schemaVersion==='ngs.concept-reference.v1';
 const doc=snapshot?.document,groups=doc?.hierarchy?.groups,archived=flat?[]:doc?.hierarchy?.archivedCategoryIds;
 require(doc?.projectId===masterConceptProjectId&&Array.isArray(doc.sections)&&(flat||Array.isArray(groups))&&
  Array.isArray(archived)&&!archived.includes(id)&&
  (flat||groups.every(g=>Array.isArray(g?.categoryIds))),'CINEMATIC_DESIGN_UNAVAILABLE');
 const group=groups?.filter(g=>g.id===cinematicDesignGroup);
 require(flat||(group.length===1&&group[0].categoryIds.includes(id)&&
  groups.flatMap(g=>g.categoryIds).filter(v=>v===id).length===1),'CINEMATIC_DESIGN_UNAVAILABLE');
 const design=doc.sections.filter(x=>x?.id===id),section=design[0];
 require(design.length===1&&section.title===title&&Array.isArray(section.fields)&&
  section.fields.length===1&&section.fields[0]?.id==='content'&&typeof section.fields[0]?.value==='string',
  'CINEMATIC_DESIGN_UNAVAILABLE');
 const sourceMarkdown=section.fields[0].value;
 const directionHeading='## 스토리 연출 이미지 · 미캐스팅';
 // Every cinematic request reads exactly the same full document. The separate
 // background-source workflow keeps its preexisting auxiliary excerpt.
 const marker=forBackgroundSource?sourceMarkdown.indexOf('\n'+directionHeading+'\n'):-1;
 const markdown=marker<0?sourceMarkdown:sourceMarkdown.slice(0,marker).trimEnd();
 const selected={categoryId:id,markdown,sha256:sha(markdown)};
 require(validCinematicDesign(selected,background),'CINEMATIC_DESIGN_UNAVAILABLE');
 if(!background)return selected;
 const sectionMatches=doc.sections.filter(x=>x?.id==='expression');
 require(sectionMatches.length===1&&!archived.includes('expression')&&Array.isArray(sectionMatches[0].fields),'BACKGROUND_COMMON_DESIGN_UNAVAILABLE');
 const common=commonIds.map((id,i)=>{
  const matches=sectionMatches[0].fields.filter(x=>x?.id===id);
  require(matches.length===1,'BACKGROUND_COMMON_DESIGN_UNAVAILABLE');
  const text=typeof matches[0].value==='string'?matches[0].value:JSON.stringify(matches[0].value);
  require(validText(text,8000,16000),'BACKGROUND_COMMON_DESIGN_UNAVAILABLE');
  let obj;try{obj=JSON.parse(text);}catch{}
  require(obj?.schemaVersion===commonSchemas[i],'BACKGROUND_COMMON_DESIGN_UNAVAILABLE');
  return {id,sha256:sha(text),text};
 });
 return {design:selected,common};
}
export const validCinematicSourceRenderInput=v=>{
 if(!v||typeof v!=='object')return false;
 const {design,referenceContext,...input}=v;
 return validCinematicSource(input)&&validCinematicDesign(design)&&
  (input.references?validCinematicReferenceContext(input.references,referenceContext):!Object.hasOwn(v,'referenceContext'));
};
export const validBackgroundRenderInput=v=>exact(v,['title','prompt','design','common'])&&
 validText(v.title,120,480)&&validText(v.prompt,2800,12000)&&validCinematicDesign(v.design,true)&&
 Array.isArray(v.common)&&v.common.length===2&&v.common.every((f,i)=>{
  try{return exact(f,['id','sha256','text'])&&f.id===commonIds[i]&&validText(f.text,8000,16000)&&
   f.sha256===sha(f.text)&&JSON.parse(f.text).schemaVersion===commonSchemas[i];}catch{return false;}
 });
const signature=Buffer.from('89504e470d0a1a0a','hex');
export function sourceGeometry(png,{background=false,pixelDraft=false}={}){
 const format=Buffer.isBuffer(png)&&png.length>=57&&png.length<=(background?backgroundQhdBytes:8*1024*1024)&&
  png.subarray(0,8).equals(signature)&&png.readUInt32BE(8)===13&&png.toString('ascii',12,16)==='IHDR';
 require(format,'CINEMATIC_SOURCE_PNG_INVALID');
 const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
 if(background&&!pixelDraft?!isBackgroundStill(width,height):(width<1||height<1||width>4096||height>4096||width*height>8388608||pixelDraft&&Math.abs(width*9-height*16)>8))throw Object.assign(Error('CINEMATIC_SOURCE_PNG_GEOMETRY_INVALID'),{width,height});
 require(png[24]===8&&[2,6].includes(png[25]),'CINEMATIC_SOURCE_PNG_INVALID');
 return {width,height};
}
function nextNamed(dbPath){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND r.request_type=? AND r.schema_version=?
   AND t.task_type=? AND t.task_key=? AND t.worker_type='image' AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}
   AND t.depends_on_task_id IS NULL ORDER BY r.registered_at,t.official_request_id LIMIT 1`)
   .get(namedPortraitType,namedPortraitAddSchema,namedPortraitType,namedPortraitTask)??null;
 }finally{db.close();}
}
export function nextCinematicSourceFromPath(dbPath,operation=sourceType){
 if(operation===namedPortraitType)return nextNamed(dbPath);
 if(operation===eightType)return nextEightWayFromPath(dbPath);
 const profile=sourceProfiles[operation];
 const find=predecessorKey=>nextWorkflowTaskFromPath(dbPath,{workerType,taskType:profile.type,taskKey:profile.key,predecessorKey});
 if(profile.chain===2)return oldestRunnable(dbPath,[find(chainKeys[0]),find(chainV2Keys[0])])[0]??null;
 return find(profile.v2==='spiritual'?chainV2Keys[0]:null);
}
export function nextEightWayFromPath(dbPath){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND r.request_type=? AND r.schema_version=?
   AND t.task_type=? AND t.worker_type='image' AND t.result_ref IS NULL AND t.depends_on_task_id IS NULL
   AND ${workflowTaskEligibleSql(db,'t')} ORDER BY r.registered_at,t.official_request_id,t.task_key LIMIT 1`)
   .get(eightType,eightSchema,eightType)??null;
 }finally{db.close();}
}
const require=(ok,code='CINEMATIC_SOURCE_CLAIM_BINDING')=>{if(!ok)throw Error(code);};
const scope=`r.state='planned' AND r.reason IS NULL AND r.project_id=? AND r.request_type=? AND r.schema_version=?
 AND t.worker_type=? AND t.task_type=? AND t.task_key=? AND t.result_ref IS NULL`;
const args=p=>[projectId,p.type,p.schema,workerType,p.type,p.key];
const taskIdFor=(id,profile)=>'workflow.task.'+sha(canonical([id,profile.key]));
const refFor=(id,profile)=>projectId+'/cinematics/'+profile.collection+'/'+id+'.json';
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const v=fn();db.exec('COMMIT');return v;}
 catch(e){db.exec('ROLLBACK');throw e;}
}
function candidate(db,t,stamp){
 const running=stamp!==undefined;
 const row=db.prepare(`SELECT t.*,r.payload,r.payload_sha256,r.registered_at
  FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id) WHERE ${t.profile.chain===2?scope.replace('r.schema_version=?','r.schema_version IN (?,?)'):scope}
  AND t.task_id=? AND t.official_request_id=? AND ${running?"t.status='running' AND t.updated_at=?":workflowTaskEligibleSql(db,'t')}`)
  .get(...(t.profile.chain===2?[projectId,t.profile.type,t.profile.schema,chainV2Schema,workerType,t.profile.type,t.profile.key]:args(t.profile)),t.taskId,t.officialRequestId,...(running?[stamp]:[]));
 if(!row)return null;
 const p=JSON.parse(row.payload),background=Boolean(t.profile.chain||t.profile.v2);
 if(t.profile.eight){
  const wire=validateEight(p,projectId),expected=eightInputs(p).find(x=>x.key===t.profile.key);
  require(wire===row.payload&&sha(wire)===row.payload_sha256&&expected&&
   canonical(expected.input)===row.task_input&&row.depends_on_task_id===null,'NPC_EIGHT_CLAIM_BINDING');
  return {input:expected.input,row};
 }
 let parentSha256=null;
 const split=t.profile.vision||p.schemaVersion===chainV2Schema&&Object.hasOwn(p,'spiritualRequirements');
 const fields=t.profile.named?namedPortraitAddFields:t.profile.ui?uiInputKeys:background?[...Object.keys(backgroundLims),...(split?['spiritualRequirements']:[])]:[...inputKeys,...(Object.hasOwn(p,'references')?['references']:[])];
 const valid=t.profile.named?namedPortraitInput:t.profile.ui?uiInput:background?validBackground:validCinematicSource;
 const v2=t.profile.vision||p.schemaVersion===chainV2Schema;
 const referenceKeys=v2&&Object.hasOwn(p,'sourceSceneSha256')?['sourceSceneSha256']:[];
 require(exact(p,['schemaVersion','projectId',...fields,...referenceKeys])&&(!referenceKeys.length||digest(p.sourceSceneSha256))&&(p.schemaVersion===t.profile.schema||t.profile.chain===2&&v2)&&p.projectId===projectId&&
  canonical(p)===row.payload&&sha(row.payload)===row.payload_sha256);
 const input=Object.fromEntries(fields.map(k=>[k,p[k]]));
 const taskInput=v2?{...input,sourceSceneSha256:p.sourceSceneSha256??null}:input;
 require((t.profile.named?valid(input):valid(input))&&canonical(taskInput)===row.task_input);
 const tasks=db.prepare(`SELECT task_id,task_key,task_type,worker_type,task_input,depends_on_task_id,status,result_ref FROM workflow_tasks
  WHERE official_request_id=? AND (?=0 OR task_key IN ('planning_add','npc_portrait_add')) LIMIT 5`).all(t.officialRequestId,Number(Boolean(t.profile.named)));
 if(v2){
  const keys=t.profile.vision?chainV2Keys.slice(0,2):chainV2Keys;
  require(tasks.length===keys.length&&keys.every((key,i)=>{
   const q=tasks.find(v=>v.task_key===key),parent=i===3?chainV2Keys[2]:i?chainV2Keys[0]:null;
   const targetParent=t.profile.key===chainV2Keys[0]?null:chainV2Keys[0];
   return q&&q.task_id===taskIdFor(t.officialRequestId,{key})&&q.task_type===t.profile.type&&q.worker_type===(i===3?'postprocess':'image')&&
    q.task_input===row.task_input&&q.depends_on_task_id===(parent?taskIdFor(t.officialRequestId,{key:parent}):null)&&
    (key!==targetParent||q.status==='completed');
  }));
  if(t.profile.key!==chainV2Keys[0]){
   parentSha256=/^binari\/cinematics\/backgrounds\/([a-f0-9]{64})\.json$/u.exec(tasks.find(q=>q.task_key===chainV2Keys[0])?.result_ref??'')?.[1];
   require(parentSha256);
  }
 }else if(t.profile.chain){
  require(tasks.length===3&&chainKeys.every((key,i)=>{
   const q=tasks.find(v=>v.task_key===key),id=key=>taskIdFor(t.officialRequestId,{key});
   return q&&q.task_id===id(key)&&q.task_type===t.profile.type&&q.worker_type===(i===2?'postprocess':'image')&&q.task_input===row.task_input&&
    q.depends_on_task_id===(i?id(chainKeys[i-1]):null)&&
    (i>=t.profile.chain-1||q.status==='completed');
  }));
 }else require(tasks.length===1&&tasks[0].task_id===t.taskId&&row.depends_on_task_id===null);
 return {input,row,v2,parentSha256,sourceSceneSha256:p.sourceSceneSha256??null};
}
function claimSource(db,t){
 require(official(t.officialRequestId)&&t.taskId===taskIdFor(t.officialRequestId,t.profile));
 return tx(db,()=>{
  const b=candidate(db,t);
  if(!b)return null;
  const {row}=b,claimStamp=Math.max(Date.now(),row.updated_at+1);
  require(Number.isSafeInteger(claimStamp)&&claimStamp<Number.MAX_SAFE_INTEGER&&Number.isSafeInteger(row.registered_at)&&
   row.registered_at>=0&&row.registered_at<=claimStamp);
  const ownerTracked=hasPortraitReadOwner(db);
  require(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${ownerTracked?',portrait_read_owner_pid=?':''}
   WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
   .run(claimStamp,...(ownerTracked?[process.pid]:[]),t.taskId,t.officialRequestId,row.updated_at).changes===1);
  return {...b,ownerTracked,claim:Object.freeze({taskId:t.taskId,officialRequestId:t.officialRequestId,projectId,payloadSha256:row.payload_sha256,claimStamp})};
 });
}

const validAck=(ack,resultRef)=>exact(ack,['ok','resultRef'])&&ack.ok===true&&ack.resultRef===resultRef;
class PublicationAbsentFenced extends Error{}

async function finishPublication({pds,claim,artifact,resultRef,verifyCurrent,signal,reconcileDelays}){
 let lastError;
 // Replay the exact same PNG, not the model. It can finish a partial Filex write.
 for(let i=0;i<2;i++){
  verifyCurrent();
  try{
   const ack=await pds.publishCinematicSource(claim,artifact);
   if(validAck(ack,resultRef))return;
   lastError=Error('CINEMATIC_SOURCE_ACK_UNCONFIRMED');
  }catch(error){lastError=error;}
 }
 if(typeof pds.reconcileCinematicSource!=='function')throw lastError;
 // A lost ACK proves neither absence nor completion. Filex serializes receipt
 // inspection and an attempt fence against the same lock used for publication.
 for(const wait of reconcileDelays){
  if(wait)await delay(wait,undefined,{signal});
  verifyCurrent();
  let evidence;
  try{evidence=await pds.reconcileCinematicSource(claim,signal);}
  catch{continue;}
  if(exact(evidence,['state'])&&evidence.state==='absent_fenced')throw new PublicationAbsentFenced('CINEMATIC_SOURCE_PUBLICATION_ABSENT_FENCED');
  if(exact(evidence,['state','resultRef'])&&evidence.state==='published'){
   require(evidence.resultRef===resultRef,'CINEMATIC_SOURCE_ACK_UNCONFIRMED');return;
  }
 }
 throw lastError;
}

export async function runCinematicSourceFromPath({dbPath,officialRequestId,taskId,pds,renderCinematicSource,signal,operation=sourceType,
 reconcileDelays=[0,1000,2000,4000,8000,10000,15000,20000]}){
 const profile=Object.hasOwn(sourceProfiles,operation)?sourceProfiles[operation]:null;
 require(profile!==null);
 const background=Boolean(profile.chain||profile.v2);
 if(profile.chain||profile.v2){
  const originalPds=pds;
  pds={readCinematicSource:(...a)=>originalPds.readBackgroundChain(operation,...a),readCinematicConcept:originalPds.readCinematicConcept,
   publishCinematicSource:(...a)=>originalPds.publishBackgroundChain(operation,...a),reconcileCinematicSource:(...a)=>originalPds.reconcileBackgroundChain(operation,...a)};
 }
 require(typeof pds?.readCinematicSource==='function'&&typeof pds?.readCinematicConcept==='function'&&typeof pds?.publishCinematicSource==='function'&&typeof renderCinematicSource==='function','CINEMATIC_SOURCE_PORT_REQUIRED');
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const target={officialRequestId,taskId,profile},found=claimSource(db,target);
  if(!found)return {state:'not_claimable',taskId};
  const {row,input,claim,v2,parentSha256,sourceSceneSha256}=found;

  const current=()=>{
   const next=candidate(db,target,claim.claimStamp);
   require(next&&next.parentSha256===parentSha256&&['payload','task_input','payload_sha256','registered_at'].every(k=>row[k]===next.row[k]),
    'CINEMATIC_SOURCE_CLAIM_CHANGED');
  };
  const verifyCurrent=()=>tx(db,current);
  let sent=false,ownerTracked=found.ownerTracked,stage='read-inputs';
  try{
   verifyCurrent();
   const rawBound=await pds.readCinematicSource(claim,signal,input.references?.images?.some(pin=>pin.kind==='background-composite'));
   const {sourceSha256,base64,sceneReference,referenceContext,...wire}=rawBound;
   const {sourceSceneSha256:wireReference,...bound}=wire;
   require(profile.vision?wireReference===sourceSceneSha256:wireReference===undefined||v2&&wireReference===sourceSceneSha256,'CINEMATIC_SOURCE_READ_MISMATCH');
   require((background?validBackground:validCinematicSource)(bound)&&canonical(bound)===canonical(input),'CINEMATIC_SOURCE_READ_MISMATCH');
   require(!background&&input.references?validCinematicReferenceContext(input.references,referenceContext):
     !Object.hasOwn(rawBound,'referenceContext'),'CINEMATIC_SOURCE_REFERENCE_READ_MISMATCH');
   let reference;
   if(profile.v2==='original'&&sourceSceneSha256){
    require(exact(sceneReference,['sha256','base64'])&&sceneReference.sha256===sourceSceneSha256&&
     typeof sceneReference.base64==='string'&&sceneReference.base64.length<=Math.ceil(backgroundQhdBytes/3)*4);
    const bytes=Buffer.from(sceneReference.base64,'base64');sourceGeometry(bytes,{background:true});
    require(sha(bytes)===sourceSceneSha256);
    reference={assetId:sourceSceneSha256+'.png',sha256:sourceSceneSha256,base64:sceneReference.base64};
   }else require(sceneReference===undefined);
   if(profile.chain===2||profile.v2==='spiritual'){
    require(typeof base64==='string'&&base64.length<=Math.ceil(backgroundQhdBytes/3)*4);
    const bytes=Buffer.from(base64,'base64');sourceGeometry(bytes,{background:true});
    require(sha(bytes)===sourceSha256&&(!v2||sourceSha256===parentSha256),'BACKGROUND_SOURCE_PIN_MISMATCH');
    reference={assetId:sourceSha256+'.png',sha256:sourceSha256,base64};
   }else require(sourceSha256===undefined&&base64===undefined);
   stage='read-design';
   const scope=!background?'cinematic':profile.v2==='spiritual'?'background-spiritual':profile.chain===1?'background-chain':'background';
   const snapshot=await pds.readCinematicConcept(signal,scope);
   const selected=background?selectCinematicDesign(snapshot,true):{design:selectCinematicDesign(snapshot)};
   signal?.throwIfAborted();verifyCurrent();
   stage='render';
   const backgroundStage=v2?(profile.v2??'pixel'):null;
   const spiritual=backgroundStage==='spiritual'?selectSpiritualDesign(snapshot):null;
   const png=await renderCinematicSource({...background?{title:input.title,prompt:backgroundStagePrompt(input,backgroundStage)}:input,...selected,...(profile.chain===1?{cinematic:selectCinematicDesign(snapshot,false,true)}:{}),...(backgroundStage?{backgroundStage}:{}),...(profile.vision?{backgroundWorkflow:'vision'}:{}),...(spiritual?{spiritual}:{}),...(reference?{reference}:{}),...(referenceContext?{referenceContext}:{})},{signal});
   stage='validate-png';
   const geometry=sourceGeometry(png,{background,pixelDraft:backgroundStage==='pixel'}),sha256=sha(png);
   const resultRef=referenceContext?.story?.parentStoryId?
    `binari/stories/${referenceContext.story.parentStoryId}/directions/${officialRequestId}/metadata.json`:refFor(sha256,profile);
   require(!v2||!reference||sha256!==reference.sha256,'BACKGROUND_RENDER_UNCHANGED');
   require(!referenceContext?.images.some(image=>image.sha256===sha256),'CINEMATIC_SOURCE_RENDER_UNCHANGED');
   const artifact={sha256,bytes:png.length,...geometry,base64:png.toString('base64')};
   signal?.throwIfAborted();verifyCurrent();
   stage='release-prewrite-owner';
   if(ownerTracked){
    require(await settleFailure(()=>finishPortraitRead(db,claim)),'CINEMATIC_SOURCE_OWNER_CHANGED');
    ownerTracked=false;
   }
   signal?.throwIfAborted();
   stage='publish';
   sent=true;
   await finishPublication({pds,claim,artifact,resultRef,verifyCurrent,signal,reconcileDelays});
   stage='record-completion';
   await retrySqliteBusy(()=>{
    tx(db,()=>{
     current();
     require(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
      WHERE task_id=? AND official_request_id=? AND status='running' AND result_ref IS NULL AND updated_at=?`)
      .run(resultRef,Math.max(Date.now(),claim.claimStamp+1),taskId,officialRequestId,claim.claimStamp).changes===1);
    });
   },taskId);
   return {state:'completed',taskId,resultRef,designSha256:selected.design.sha256};
  }catch(error){
   const allowed=new Set(['CINEMATIC_SOURCE_PNG_INVALID','CINEMATIC_SOURCE_PNG_GEOMETRY_INVALID','CINEMATIC_SOURCE_READ_MISMATCH',
    'CINEMATIC_SOURCE_REFERENCE_READ_MISMATCH','CINEMATIC_SOURCE_RENDER_UNCHANGED',
    'CINEMATIC_SOURCE_OWNER_CHANGED','CINEMATIC_SOURCE_CLAIM_CHANGED','CINEMATIC_SOURCE_ACK_UNCONFIRMED','CINEMATIC_DESIGN_UNAVAILABLE','BACKGROUND_COMMON_DESIGN_UNAVAILABLE','BACKGROUND_SPIRITUAL_DESIGN_UNAVAILABLE','BACKGROUND_RENDER_UNCHANGED','BACKGROUND_SOURCE_PIN_MISMATCH',
    'CINEMATIC_SOURCE_PUBLICATION_ABSENT_FENCED',
    'WORKFLOW_IMAGE_CLI_OUTCOME_UNCONFIRMED','WORKFLOW_IMAGE_CLI_PROCESS_FAILED','WORKFLOW_IMAGE_CLI_RESPONSE_INVALID',
    'WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED','WORKFLOW_IMAGE_CLI_RESULT_REJECTED','WORKFLOW_IMAGE_NATIVE_UNCONFIRMED',
    'WORKFLOW_IMAGE_NATIVE_TIMEOUT','WORKFLOW_IMAGE_CANCELLED','WORKFLOW_IMAGE_OUTPUT_INVALID','DOCUMENT_WORKER_LOCAL_TRANSPORT']);
   const reason=allowed.has(error?.message)?error.message:'UNCLASSIFIED';
   const diagnostic={stage,reason,...(reason==='CINEMATIC_SOURCE_PNG_GEOMETRY_INVALID'&&
    [error.width,error.height].every(n=>Number.isSafeInteger(n)&&n>=0&&n<16384)?{width:error.width,height:error.height}:{})};
   // Native generation only returns private scratch bytes; it never publishes.
   // Any failure before the first storage RPC is safe for the normal retry policy.
   if(!sent||error instanceof PublicationAbsentFenced){
    try{
     const changed=await settleFailure(()=>ownerTracked?finishPortraitRead(db,claim,{failed:true,error}):markWorkflowTaskFailed(db,{...claim,workerType,error}));
     if(changed)return {state:'failed',taskId,code:sent?reason:stage==='read-design'?(reason.startsWith('BACKGROUND_')?reason:'CINEMATIC_DESIGN_UNAVAILABLE'):'CINEMATIC_SOURCE_FAILED_BEFORE_PUBLISH',diagnostic};
     diagnostic.failureTransition='CLAIM_NOT_UPDATED';
    }catch{
     diagnostic.failureTransition='STATE_WRITE_UNCONFIRMED';
    }
   }
   return {state:'requires_reconciliation',taskId,code:'CINEMATIC_SOURCE_RECONCILIATION_REQUIRED',diagnostic};
  }
 }finally{db.close();}
}

// Share claims/dispatch with the existing ImageGen slots, but keep UI assets and
// their PDS-owned completion out of cinematic publication and recovery code.
export async function runUiAssetFromPath({dbPath,officialRequestId,taskId,pds,renderUiAsset,render,signal,operation}){
 const named=operation===namedPortraitType,eight=operation===eightType,referenced=named||eight;
 require((referenced||operation===uiGen)&&typeof pds?.readUiAsset==='function'&&typeof pds?.publishUiAsset==='function'&&
  typeof (referenced?render:renderUiAsset)==='function','UI_ASSET_PORT_REQUIRED');
 const config=sourceProfiles[operation];
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const key=eight?db.prepare('SELECT task_key FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId)?.task_key:null;
  if(eight&&!/^portrait8_[0-9]{1,2}_(?:n|ne|e|se|s|sw|w|nw)$/u.test(key??''))return {state:'not_claimable',taskId};
  const profile=eight?{...config,key}:config;
  const target={officialRequestId,taskId,profile},found=claimSource(db,target);
  if(!found)return {state:'not_claimable',taskId};
  const {input,claim}=found;
  let stage='read',sent=false;
  try{
   const folderKey=named?namedPortraitWorkerKey(taskId):undefined;
   const bound=await pds.readUiAsset(operation,claim,signal,folderKey);
   let artifact;
   if(eight){
    const {basis,character,artDirection,reference,...fields}=bound??{};
    require(eightInput(fields)&&canonical(fields)===canonical(input)&&/^[a-f0-9]{64}$/u.test(basis??'')&&
     character?.npcId===input.npcId&&typeof artDirection==='string'&&typeof reference?.base64==='string'&&
     reference.sha256===input.source.sha256&&sha(Buffer.from(reference.base64,'base64'))===reference.sha256,
     'NPC_EIGHT_INPUT_MISMATCH');
    stage='render';
    const png=await render({character,artDirection,poseDirection:'Keep the exact source stance, expression, props, attire, scale, and art style. Render only the selected view.',
     reference,imageStyle:'original-eight-way.v1',posePreset:input.source.id,direction:input.direction,generationId:officialRequestId},{signal});
    sourceGeometry(png);
    artifact={basis,sha256:sha(png),base64:png.toString('base64')};
   }else if(named){
    const {basis,character,artDirection,reference,poseDirection,...fields}=bound??{};
    require(canonical(fields)===canonical({...input,key:folderKey})&&/^[a-f0-9]{64}$/u.test(basis??'')&&
     character?.npcId===input.npcId&&typeof artDirection==='string'&&typeof poseDirection==='string'&&poseDirection.trim()&&
     poseDirection===input.requirements&&typeof reference?.base64==='string'&&
     /^[a-f0-9]{64}$/u.test(reference.sha256??'')&&sha(Buffer.from(reference.base64,'base64'))===reference.sha256,
     'NPC_NAMED_PORTRAIT_INPUT_MISMATCH');
    stage='render';
    const png=await render({character,artDirection,poseDirection,reference,imageStyle:'named-portrait',posePreset:folderKey},{signal});
    sourceGeometry(png);
    artifact={basis,sha256:sha(png),base64:png.toString('base64')};
   }else{
    const {design,...fields}=bound??{};
    require(uiInput(fields)&&canonical(fields)===canonical(input)&&uiDesign(design),'UI_ASSET_INPUT_MISMATCH');
    stage='render';
    const png=uiPng(await renderUiAsset({...input,design},{signal}));
    artifact={sha256:sha(png),base64:png.toString('base64'),designSha256:design.sha256};
   }
   signal?.throwIfAborted();
   stage='publish';
   sent=true;
   const ref=eight?eightRef(input):named?namedPortraitRef({...input,key:folderKey}):projectId+'/ui/assets/'+officialRequestId+'/manifest.json';
   const response=await pds.publishUiAsset(operation,claim,artifact,folderKey);
   require(validAck(response,ref),'UI_ASSET_PUBLISH_UNCONFIRMED');
   return {state:'completed',taskId,resultRef:ref};
  }catch(error){
   // If a transport disconnect happens before PDS reserves this claim, fail
   // it atomically so a late request cannot publish. After reservation only
   // PDS/its save reaper can settle it. Do not rerender for an ambiguous ACK.
   try{
    const changed=await settleFailure(()=>{
     if(!sent)return found.ownerTracked?finishPortraitRead(db,claim,{failed:true,error}):markWorkflowTaskFailed(db,{...claim,workerType,error});
     const hasSave=db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='save_started_at');
     if(!hasSave)return false;
     return db.prepare(`UPDATE workflow_tasks SET status='failed',updated_at=?${found.ownerTracked?',portrait_read_owner_pid=NULL':''}
       WHERE task_id=? AND official_request_id=? AND status='running' AND updated_at=? AND result_ref IS NULL AND save_started_at IS NULL`)
      .run(Math.max(Date.now(),claim.claimStamp+1),taskId,officialRequestId,claim.claimStamp).changes===1;
    });
    const status=db.prepare('SELECT status FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId)?.status;
    if(changed||status==='failed')return {state:'failed',taskId,code:sent?'UI_ASSET_STORAGE_FAILED':'UI_ASSET_FAILED_BEFORE_PUBLISH',diagnostic:{stage}};
   }catch{/* leave owned save for PDS expiry */}
   return {state:'requires_reconciliation',taskId,code:'UI_ASSET_HANDOFF_UNCONFIRMED',diagnostic:{stage}};
  }
 }finally{db.close();}
}
