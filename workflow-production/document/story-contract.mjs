import {mapFields as exact,mapCanonical as canonical,officialId} from './map-contract.mjs';
import {actorText as text} from './actor-contract.mjs';

export const storyTypes=['story.generate','story.update','story.revise'];
export const storySchemas=['ngs.story-generate.v1','ngs.story-update.v1','ngs.story-revise.v1'];
export const storyStage='story_script';
export const storyPds='/v1/stories/ownership/workflow-story';
export const storyCapability='workflow.story.v1';
export const storyRef=id=>'binari/cinematics/stories/'+id+'/metadata.json';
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
export function validStoryRequest(p,type){
 const i=storyTypes.indexOf(type),base=['schemaVersion','projectId'],pin=['storyId','expectedRevision','expectedOfficialRequestId'];
 const hasCast=p!==null&&typeof p==='object'&&Object.hasOwn(p,'cast');
 if(i<0||!exact(p,i===0?[...base,'title','intent',...(hasCast?['cast']:[])]:i===1?[...base,...pin,'script','bindings']:[...base,...pin,'instructions','cast'])||
  p.schemaVersion!==storySchemas[i]||p.projectId!=='binari'||Buffer.byteLength(canonical(p))>44*1024)return false;
 return i===0?text(p.title,100)&&text(p.intent,4000)&&(!hasCast||validStoryCast(p.cast)):
  officialId(p.storyId)&&officialId(p.expectedOfficialRequestId)&&Number.isSafeInteger(p.expectedRevision)&&
  p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&
  (i===1?validStoryScript(p.script)&&validBindings(p.bindings,p.script):text(p.instructions,4000)&&validStoryCast(p.cast));
}
