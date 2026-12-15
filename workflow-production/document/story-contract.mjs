import {mapFields as exact,mapCanonical as canonical,officialId} from './map-contract.mjs';
import {actorText as text} from './actor-contract.mjs';

export const storyTypes=['story.generate','story.update','story.revise','story.derive','character.design','prop.document'];
export const storySchemas=['ngs.story-generate.v1','ngs.story-update.v1','ngs.story-revise.v1','ngs.story-derive','ngs.character-design','ngs.prop-document'];
export const storyStage='story_script';
export const storyPds='/v1/stories/ownership/workflow-story';
export const storyCapability='workflow.story.v1';
export const storyRef=(id,isCharacter=false,parent=null,design=null,isProp=false)=>isProp?'binari/prop-documents/'+id+'/overview/metadata.json':isCharacter?
 'binari/character-plans/'+(parent?parent+'/plans/'+id:id+'/overview')+'/metadata.json':
 'binari/stories/'+(design?design.story.id+'/'+design.kind+'s/'+id:id+'/overview')+'/metadata.json';
export const storyRequestId=(p,oid)=>['regenerate','regenerate-plan','link-npc','link-images'].includes(p.action)&&[storySchemas[4],storySchemas[5]].includes(p.schemaVersion)?p.source.id:p.storyId??oid;
export const storyCharacterParent=p=>p.schemaVersion===storySchemas[4]&&p.action==='plan'?p.source.id:
 p.schemaVersion===storySchemas[4]&&p.action==='regenerate-plan'?p.parentId:null;
const id=v=>typeof v==='string'&&/^[a-z][a-z0-9_-]{0,63}$/u.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v);
const assetId=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/u.test(v);
export const storyScriptLimit=40*1024;
const castRoleId=id;
export const storyNpcId=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(v);
export function validStoryCast(v){
 if(!Array.isArray(v)||v.length>16)return false;
 const ids=new Set();
 return v.every(r=>exact(r,['id','label','description','npcId'])&&castRoleId(r.id)&&!ids.has(r.id)&&
  Boolean(ids.add(r.id))&&text(r.label,100)&&text(r.description,300)&&(r.npcId===null||storyNpcId(r.npcId)));
}
export function validStoryScript(v){
 if(!exact(v,['roles','beats'])||!Array.isArray(v.roles)||v.roles.length>32||
  !Array.isArray(v.beats)||!v.beats.length||v.beats.length>128)return false;
 const roles=new Set(),beats=new Set();
 for(const r of v.roles){
  if(!exact(r,['id','label','description'])||!id(r.id)||roles.has(r.id)||!text(r.label,100)||!text(r.description,1000))return false;
  roles.add(r.id);
 }
 for(const b of v.beats){
  if(!exact(b,['id','kind','roleId','text','direction'])||!id(b.id)||beats.has(b.id)||!text(b.direction,1000))return false;
  if(!(b.kind==='dialogue'?roles.has(b.roleId)&&text(b.text,4000):
    ['direction','cinematic'].includes(b.kind)&&b.roleId===null&&b.text===''))return false;
  beats.add(b.id);
 }
 return Buffer.byteLength(canonical(v))<=storyScriptLimit;
}
function validBindings(v,script){
 if(!exact(v,['actors','cinematics','tts']))return false;
 const roles=new Set(script.roles.map(r=>r.id));
 const cinematic=new Set(script.beats.filter(b=>b.kind==='cinematic').map(b=>b.id));
 const dialogue=new Set(script.beats.filter(b=>b.kind==='dialogue').map(b=>b.id));
 const list=(arr,keys,key,allowed,test)=>Array.isArray(arr)&&arr.length<=allowed.size&&
  new Set(arr.map(x=>x?.[key])).size===arr.length&&arr.every(x=>exact(x,keys)&&allowed.has(x[key])&&test(x));
 return list(v.actors,['roleId','actorId'],'roleId',roles,x=>officialId(x.actorId))&&
  list(v.cinematics,['beatId','cinematicId'],'beatId',cinematic,x=>assetId(x.cinematicId))&&
  list(v.tts,['beatId','voiceId','sha256'],'beatId',dialogue,x=>assetId(x.voiceId)&&hash(x.sha256));
}
const characterLink=r=>exact(r,['id','kind'])&&['character-overview','character-plan'].includes(r.kind)&&officialId(r.id);
const characterLinks=v=>Array.isArray(v)&&v.length<=16&&new Set(v.map(r=>r?.id)).size===v.length&&v.every(characterLink);

const propIds=v=>Array.isArray(v)&&v.length<=128&&new Set(v).size===v.length&&v.every(id=>typeof id==='string'&&id.length>=2&&id.length<=80&&id===id.trim()&&/^[a-z0-9]+(?:[-._][a-z0-9]+)*$/u.test(id));
const backgroundIds=v=>Array.isArray(v)&&v.length<=128&&new Set(v).size===v.length&&v.every(id=>typeof id==='string'&&id.length===82&&/^background\.layers\.[a-f0-9]{64}$/u.test(id));

const propDocumentIds=v=>Array.isArray(v)&&v.length<=128&&v.every(officialId)&&new Set(v).size===v.length;
export function validStoryRequest(p,type){
 const v=p;
 if(type===storyTypes[5]){
  const mode=v?.action;
  return ['generate','regenerate','link-images'].includes(mode)&&exact(v,['schemaVersion','projectId','action','title','intent','source',...(mode==='link-images'?['imagePropIds']:[])])&&
   v.schemaVersion===storySchemas[5]&&v.projectId==='binari'&&text(v.title,100)&&text(v.intent,4000)&&
   (mode==='generate'?v.source===null:designPin(v.source))&&(mode!=='link-images'||propIds(v.imagePropIds));
 }
 if(v&&Object.hasOwn(v,'propDocumentReferences')){
  return type===storyTypes[1]&&exact(v,['schemaVersion','projectId','storyId','expectedRevision','expectedOfficialRequestId','propDocumentReferences'])&&
   v.schemaVersion===storySchemas[1]&&v.projectId==='binari'&&officialId(v.storyId)&&officialId(v.expectedOfficialRequestId)&&
   Number.isSafeInteger(v.expectedRevision)&&v.expectedRevision>=1&&v.expectedRevision<Number.MAX_SAFE_INTEGER&&propDocumentIds(v.propDocumentReferences);
 }
 if(p&&Object.hasOwn(p,'propReferences')){
  return type===storyTypes[1]&&exact(p,['schemaVersion','projectId','storyId','expectedRevision','expectedOfficialRequestId','propReferences'])&&
   p.schemaVersion===storySchemas[1]&&p.projectId==='binari'&&(officialId)(p.storyId)&&(officialId)(p.expectedOfficialRequestId)&&
   Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&propIds(p.propReferences);
 }
 if(p&&Object.hasOwn(p,'backgroundReferences')){
  return type===storyTypes[1]&&exact(p,['schemaVersion','projectId','storyId','expectedRevision','expectedOfficialRequestId','backgroundReferences'])&&
   p.schemaVersion===storySchemas[1]&&p.projectId==='binari'&&(officialId)(p.storyId)&&(officialId)(p.expectedOfficialRequestId)&&
   Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&backgroundIds(p.backgroundReferences);
 }
 if(type===storyTypes[4])return characterRequest(p);
 if(p&&Object.hasOwn(p,'storyReferences')){
  const ids=p.storyReferences;
  return type===storyTypes[1]&&exact(p,['schemaVersion','projectId','storyId','expectedRevision','expectedOfficialRequestId','storyReferences'])&&
   p.schemaVersion===storySchemas[1]&&p.projectId==='binari'&&officialId(p.storyId)&&officialId(p.expectedOfficialRequestId)&&
   Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&
   Array.isArray(ids)&&ids.length<=16&&new Set(ids).size===ids.length&&ids.every(id=>officialId(id)&&id!==p.storyId);
 }
 if(p&&Object.hasOwn(p,'characterReferences')){
  const {characterReferences}=p;
  return type===storyTypes[1]&&exact(p,['schemaVersion','projectId','storyId','expectedRevision','expectedOfficialRequestId','characterReferences'])&&
   p.schemaVersion===storySchemas[1]&&p.projectId==='binari'&&officialId(p.storyId)&&officialId(p.expectedOfficialRequestId)&&
   Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&
   characterLinks(characterReferences)&&characterReferences.every(r=>r.id!==p.storyId);
 }
 if(p&&Object.hasOwn(p,'references')){
  const {references,...rest}=p;
  return type!==storyTypes[1]&&(validStoryReferences(references)||type===storyTypes[2]&&Array.isArray(references)&&!references.length)&&references.every(x=>x.id!==rest.storyId&&(![storyTypes[0],storyTypes[2]].includes(type)||!['chapter','dialogue'].includes(x.kind))&&!rest.design)&&
   Buffer.byteLength(canonical(p))<=44*1024&&validStoryRequest(rest,type);
 }
 if(type===storyTypes[3])return derivedStory(p)&&Buffer.byteLength(canonical(p))<=44*1024;
 const i=storyTypes.indexOf(type),base=['schemaVersion','projectId'],pin=['storyId','expectedRevision','expectedOfficialRequestId'];
 const hasCast=p!==null&&typeof p==='object'&&Object.hasOwn(p,'cast');
 if(i<0||!exact(p,i===0?[...base,'title','intent',...(hasCast?['cast']:[])]:i===1?[...base,...pin,'script','bindings']:[...base,...pin,'instructions','cast',...(p&&Object.hasOwn(p,'title')?['title']:[])])||
  p.schemaVersion!==storySchemas[i]||p.projectId!=='binari'||Buffer.byteLength(canonical(p))>44*1024)return false;
 return i===0?text(p.title,100)&&text(p.intent,4000)&&(!hasCast||validStoryCast(p.cast)):
  officialId(p.storyId)&&officialId(p.expectedOfficialRequestId)&&Number.isSafeInteger(p.expectedRevision)&&
  p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&
  (i===1?validStoryScript(p.script)&&validBindings(p.bindings,p.script):(!Object.hasOwn(p,'title')||text(p.title,100))&&text(p.instructions,4000)&&validStoryCast(p.cast));
}

const designId=officialId;
const designPin=p=>exact(p,['id','revision','officialRequestId'])&&designId(p.id)&&designId(p.officialRequestId)&&Number.isSafeInteger(p.revision)&&p.revision>=1;
export function validStoryDesign(v){
 return exact(v,['kind','story','chapter'])&&designPin(v.story)&&
 (v.kind==='chapter'?v.chapter===null:v.kind==='dialogue'&&designPin(v.chapter)&&v.chapter.id!==v.story.id);
}
const derivedStory=v=>v?.design?.kind==='chapter'?
 exact(v,['schemaVersion','projectId','title','intent','design',...(Object.hasOwn(v,'storyId')?['storyId','expectedRevision','expectedOfficialRequestId']:[])])&&
 v.schemaVersion===storySchemas[3]&&v.projectId==='binari'&&text(v.title,100)&&text(v.intent,4000)&&validStoryDesign(v.design)&&
 (!Object.hasOwn(v,'storyId')||v.storyId!==v.design.story.id&&designPin({id:v.storyId,revision:v.expectedRevision,officialRequestId:v.expectedOfficialRequestId})&&v.expectedRevision<Number.MAX_SAFE_INTEGER):
 exact(v,['schemaVersion','projectId','title','intent','design'])&&v.schemaVersion===storySchemas[3]&&
 v.projectId==='binari'&&text(v.title,100)&&text(v.intent,4000)&&validStoryDesign(v.design);

export const validStoryReferences=refs=>Array.isArray(refs)&&refs.length>=1&&refs.length<=16&&
 new Set(refs.map(r=>r?.id)).size===refs.length&&refs.every(r=>exact(r,['id','revision','officialRequestId','kind'])&&
  ['story','chapter','dialogue','character-overview','character-plan'].includes(r.kind)&&designPin({id:r.id,revision:r.revision,officialRequestId:r.officialRequestId}));

export const characterRoot='character-plans';
export const validCharacterRecord=v=>exact(v,['kind','category','base','sourceNpcId',...(v&&Object.hasOwn(v,'imageNpcIds')?['imageNpcIds']:[])])&&
 (!Object.hasOwn(v,'imageNpcIds')||v.kind==='overview'&&validCharacterImageLinks(v.imageNpcIds)&&v.imageNpcIds.length>0)&&
 (v.sourceNpcId===null||storyNpcId(v.sourceNpcId))&&
 (v.kind==='overview'?v.category===null&&v.base===null:v.kind==='plan'&&(v.category===null||text(v.category,100))&&designPin(v.base));
const validCharacterImageLinks=ids=>Array.isArray(ids)&&ids.every(storyNpcId)&&new Set(ids).size===ids.length&&JSON.stringify(ids).length<=32*1024;
function characterRequest(v){
 const mode=v?.action;
 return exact(v,['schemaVersion','projectId','action','title','intent','source','sourceNpcId',...(mode==='regenerate-plan'?['parentId']:mode==='link-npc'?['imageNpcIds']:[])])&&
 v.schemaVersion===storySchemas[4]&&v.projectId==='binari'&&text(v.title,100)&&text(v.intent,4000)&&
 (v.sourceNpcId===null||storyNpcId(v.sourceNpcId))&&
 (mode==='generate'?v.source===null:mode==='link-npc'?designPin(v.source)&&v.sourceNpcId===null&&validCharacterImageLinks(v.imageNpcIds):mode==='regenerate'?designPin(v.source):
  ['plan','regenerate-plan'].includes(mode)&&designPin(v.source)&&v.sourceNpcId===null&&
  (mode==='plan'||designId(v.parentId)&&v.parentId!==v.source.id));
}

export const validDialogueMarkdown=value=>typeof value==='string'&&value.trim().length>0&&
 value.trim().split(/\r?\n/u).filter(line=>line.trim()).every(line=>
  /^- \*\*(?=\S)[^*|\[\]<>\r\n]{1,60}\*\* \[감정: (?=\S)[^*|\[\]<>\r\n]{1,80}\]: \S[^\r\n]*$/u.test(line));
