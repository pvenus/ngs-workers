/** Only fixed, versioned Markdown in the worker package can shape the prompt. */
import {readFile} from 'node:fs/promises';
import {planningHeadings} from './planning-markdown.mjs';

export const representativeFullFormRule=[
 'Mandatory representative portrait framing: show the entire intended subject in one uncropped frame, with clear margin around the whole silhouette and all extremities on a transparent background.',
 'For a human or humanoid, include the head through both feet or footwear. For an animal, include the head, body and every present extremity (paws, hooves, wings and tail as applicable). For other forms, include the whole visible outline without inventing anatomy.',
 'Do not propose a bust, upper-body, waist-up, knee-up or close-up crop. If the brief or a supplied document emphasizes the face, hands, clothing or tools, preserve that emphasis with pose and composition inside the full-form shot. This framing rule overrides a cropped composition proposed in upstream material; it does not change identity, anatomy, garment coverage or approved equipment.',
].join(' ');
const representativePlanning=new Set(['npc.plan-overview','npc.plan-portrait-art','npc.plan-representative']);

export async function readNpcPlanningGuide(operation){
 if(!Object.hasOwn(planningHeadings,operation))throw Error('WORKFLOW_PLAN_GUIDE_UNKNOWN');
 let guide;
 try{
  const bytes=await readFile(new URL('./guides/'+operation.slice('npc.plan-'.length)+'.md',import.meta.url));
  if(bytes.length>16*1024)throw Error();
  guide=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim();
 }catch{throw Error('WORKFLOW_PLAN_GUIDE_UNAVAILABLE');}
 if(!guide.startsWith('# ')||!guide.includes('\n- '))throw Error('WORKFLOW_PLAN_GUIDE_INVALID');
 if(!representativePlanning.has(operation))return guide;
 const framing=operation==='npc.plan-overview'
  ? 'If you propose a representative portrait composition, explicitly describe its full-form framing.'
  : 'Explicitly write the applicable full-form and margin requirements into the first image or pose direction block in Korean, not just into supporting notes.';
 return guide+'\n- '+representativeFullFormRule+' '+framing;
}

export function requireCombatWeapon(sections){
 const lines=sections['전투 자세'].split(/\r?\n/u)
  .filter(line=>/^무기:[ \t]*/u.test(line));
 const weapon=lines.length===1?lines[0].replace(/^무기:\s*/u,'').trim():'';
 if(!/[\p{L}\p{N}]/u.test(weapon)||
    /^(?:없음|무기 없음|미정|해당 없음|무장 없음|비무장|맨손|none|unarmed|tbd|n\/a)(?:[\s.,;!?]|$)/iu.test(weapon))
  throw Error('WORKFLOW_PLAN_COMBAT_WEAPON_REQUIRED');
}
