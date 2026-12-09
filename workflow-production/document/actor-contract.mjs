import {mapFields as exact,mapCanonical as canonical,officialId} from './map-contract.mjs';

export const actorTypes=['actor.generate','actor.update'];
export const actorSchemas=['ngs.actor-generate.v1','ngs.actor-update.v1'];
export const actorStage='actor_metadata';
export const actorPds='/v1/actors/ownership/workflow-actor';
export const actorCapability='workflow.actor.v1';
export const actorRef=id=>'binari/cinematics/actors/'+id+'/metadata.json';
const directions=['nw','n','ne','w','e','sw','s','se'];
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/u.test(v);
const pin=v=>exact(v,['id','sha256'])&&id(v.id)&&typeof v.sha256==='string'&&/^[a-f0-9]{64}$/u.test(v.sha256);
export const actorText=(v,max=4000)=>typeof v==='string'&&v.length>=1&&v.length<=max&&v===v.trim()&&
 v.isWellFormed()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v);
function frameFolder(v,npcId){
 if(!exact(v,['folderPath'])||typeof v.folderPath!=='string'||v.folderPath.length>700)return false;
 const p=v.folderPath.split('/');
 if(p.length!==7||!p.every(x=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(x))||p[0]!=='npcs'||p[1]!==npcId)return false;
 if(p[2]==='spritesheets')return officialId(p[3])&&directions.includes(p[4])&&['quarter','pixel','source'].includes(p[5])&&p[6]==='frames';
 if(p[2]==='animation-items')return /^animation\.[a-f0-9]{64}$/u.test(p[3])&&p[4]==='assets'&&p[5]==='raw'&&directions.includes(p[6]);
 return p[2]==='assets'&&['animation-sequences','animation-alpha','animation-processed-directions','animation-frames'].includes(p[3])&&
  ['idle','combat','representative'].includes(p[4])&&directions.includes(p[6]);
}
function validSettings(v){
 const hasMovement=v!==null&&typeof v==='object'&&Object.hasOwn(v,'movement');
 const hasScale=v!==null&&typeof v==='object'&&Object.hasOwn(v,'displayScalePercent');
 if(!exact(v,['name','npcId','tts','motions',...(hasMovement?['movement']:[]),...(hasScale?['displayScalePercent']:[])])||
    hasScale&&(!Number.isSafeInteger(v.displayScalePercent)||v.displayScalePercent<1||v.displayScalePercent>400)||
    hasMovement&&(!exact(v.movement,['walkSpeed','runSpeed'])||
      !Object.values(v.movement).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=2000)||
      v.movement.runSpeed<v.movement.walkSpeed)||!actorText(v.name,100)||!id(v.npcId)||
  (v.tts!==null&&!pin(v.tts))||!Array.isArray(v.motions)||v.motions.length>24)return false;
 const keys=new Set();
 return v.motions.every(m=>{
  const slots=s=>exact(s,directions)&&directions.every(d=>s[d]===null||frameFolder(s[d],v.npcId));
  const hasPercent=m!==null&&typeof m==='object'&&Object.hasOwn(m,'framePercent');
  const hasDuration=m!==null&&typeof m==='object'&&Object.hasOwn(m,'durationMs');
  const extra=[...(hasPercent?['framePercent']:[]),...(hasDuration?['durationMs']:[])];
  if(hasDuration&&(!Number.isSafeInteger(m.durationMs)||m.durationMs<100||m.durationMs>10000))return false;
  if(hasPercent&&(!Number.isSafeInteger(m.framePercent)||m.framePercent<0||m.framePercent>100))return false;
  if(!(exact(m,['key','slots',...extra])&&slots(m.slots)||exact(m,['key','variants',...extra])&&exact(m.variants,['pixel','quarter'])&&Object.values(m.variants).every(slots))||
   typeof m.key!=='string'||!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u.test(m.key)||keys.has(m.key.toLowerCase()))return false;
  keys.add(m.key.toLowerCase());return true;
 });
}
export function validActorRequest(p,type){
 const i=actorTypes.indexOf(type);
 if(i===-1||!exact(p,i===0?['schemaVersion','projectId','settings','intent']:
  ['schemaVersion','projectId','actorId','expectedRevision','expectedOfficialRequestId','settings','characterNotes'])||
  p.schemaVersion!==actorSchemas[i]||p.projectId!=='binari'||!validSettings(p.settings)||Buffer.byteLength(canonical(p))>44*1024)return false;
 return i===0?actorText(p.intent):officialId(p.actorId)&&officialId(p.expectedOfficialRequestId)&&
  Number.isSafeInteger(p.expectedRevision)&&p.expectedRevision>=1&&p.expectedRevision<Number.MAX_SAFE_INTEGER&&actorText(p.characterNotes);
}
