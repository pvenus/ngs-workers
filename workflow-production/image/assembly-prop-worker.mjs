import {DatabaseSync} from 'node:sqlite';
import {canonical,sha} from './vendor/planner-f24d23a/envelope.mjs';
import {assemblyPngMax,inspectAssemblyPng} from './assembly-prop-png.mjs';
import {finishPortraitRead,hasPortraitReadOwner} from './portrait-read-owner.mjs';
import {assertDatabasePath,protectSchema,nextWorkflowTaskFromPath,oldestRunnable,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {retrySqliteBusy,saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {settleFailure} from './failure-state.mjs';

export const assemblyPropOperation='prop.assembly.image';
export const assemblyPropCreate='prop.assembly.generate', assemblyPropRevise='prop.assembly.revise';
export const assemblyPropMaster='category.add.4505e48c36767b11429c5d98bb118d45';
const masterHeading='# 조립 프랍 디자인 설계\n';
const schemas={[assemblyPropCreate]:'ngs.prop-assembly-generate.v1',[assemblyPropRevise]:'ngs.prop-assembly-revise.v1'};
const roles=Object.freeze(['original','sprite-sheet']);
const workerType='image';
const id=/^workflow\.task\.[a-f0-9]{64}$/u,official=/^request\.official\.[a-f0-9]{64}$/u,bundle=/^prop\.assembly\.[a-f0-9]{64}$/u,hash=/^[a-f0-9]{64}$/u;
const supported=['roof','pillar','wall','house'];
const kindRule={
 roof:'Create only a roof module. The fixed cell must show the triangular gable facing the viewer, and the companion cell the complete sloped tile-covered roof return including its mounting beam. No columns.',
 pillar:'Create one full square wooden pillar on its stone plinth. The fixed cell is its front profile; the other cell is only the side return surface, not a duplicated front. Align base, cap, and join height so the two parts form one pillar.',
 wall:'Create one low Korean compound wall module: mortar and rubble with plaster and a low dark tile coping. The fixed cell is a continuous front span; the depth-return cell is a short matching return only. Keep the walking baseline even.',
 house:'Create one abandoned Korean hanok building module. The fixed cell is its facade with foundation and corresponding eaves; the depth-return cell is the complementary side of the same house and roofline. Match height, join, ground line and construction.',
};
// Optional, explicit part directive in the existing requirements contract.
 // Legacy whole-building requests without the directive retain their behavior.
const structuralParts={
 'wall-cap':{kind:'wall',object:'only the dark tiled coping cap of one Korean compound wall module, with its straight underside; no wall body, plaster or stone base',fixed:'the straight tile cap elevation only',depth:'its short tile end-return only'},
 'wall-base':{kind:'wall',object:'only the stone and plaster body of one Korean compound wall module, with a straight exposed upper joint; no coping, roof or tiles',fixed:'the straight wall body elevation only',depth:'its matching short wall body return only'},
 'house-roof':{kind:'house',object:'only the tiled hip-and-gable roof of one three-bay abandoned Korean hanok, with an exposed level attachment plane; no columns, walls, doors or foundation',fixed:'the long frontal roof elevation only',depth:'its short gable-side roof return only, not a complete roof or a repeated front'},
 'house-base':{kind:'house',object:'only the structure below the roof of one three-bay abandoned Korean hanok: columns, facade, exposed level top beam and stone foundation; no roof, eaves or tiles',fixed:'the long front elevation below the roof only',depth:'its matching short wall return below the roof only'},
};
function structuralPartBrief(kind,text){
 const [head,...rest]=text.trim().split(/\r?\n/u);
 if(!head?.startsWith('[assembly-part'))return {requirements:text};
 const match=/^\[assembly-part:(wall-cap|wall-base|house-roof|house-base)\]$/u.exec(head);
 const part=match&&structuralParts[match[1]];
 check(part?.kind===kind,'PROP_ASSEMBLY_PART_INVALID');
 return {part,requirements:rest.join('\n').trim()};
}
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const check=(ok,code='PROP_ASSEMBLY_IMAGE_BINDING_INVALID')=>{if(!ok)throw Error(code);};
const bounded=(s,n,optional=false)=>typeof s==='string'&&(optional||s.trim().length>0)&&Buffer.byteLength(s)<=n;
const stageKey=i=>'prop_assembly_render_'+i;
export const assemblyPropTaskId=(parent,i)=>'workflow.task.'+sha(canonical([parent,assemblyPropOperation,i,roles[i]]));
const targetBundle=(r,p,parent)=>r===assemblyPropRevise?p.targetId:'prop.assembly.'+sha(canonical([assemblyPropCreate,parent]));
const resultRef=p=>'binari/cinematics/assembly-props/'+p.bundleId+'/versions/'+p.parentId+'/'+String(p.index).padStart(2,'0')+'-'+p.role+'.json';
export const nextAssemblyPropImage=dbPath=>oldestRunnable(dbPath,roles.map((_,i)=>nextWorkflowTaskFromPath(dbPath,{
 workerType,taskType:assemblyPropOperation,taskKey:stageKey(i),predecessorKey:i?stageKey(i-1):null,
})))[0]??null;

function candidate(db,{officialRequestId,taskId},stamp=null){
 const r=db.prepare(`SELECT r.request_type,r.project_id,r.registered_at,r.schema_version,r.payload,r.payload_sha256,t.*
   FROM workflow_runs r JOIN workflow_tasks t USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND t.official_request_id=? AND t.task_id=? AND t.result_ref IS NULL
   AND (? IS NULL AND ${workflowTaskEligibleSql(db,'t')} OR t.status='running' AND t.updated_at=?)`)
  .get(officialRequestId,taskId,stamp,stamp);
 if(!r)return null;
 const parent=JSON.parse(r.payload),slot=JSON.parse(r.task_input),index=slot.index,role=roles[index];
 const bundleId=targetBundle(r.request_type,parent,officialRequestId);
 check((r.request_type===assemblyPropCreate||r.request_type===assemblyPropRevise)&&
  r.schema_version===schemas[r.request_type]&&parent.schemaVersion===r.schema_version&&parent.projectId==='binari'&&r.project_id==='binari'&&
  canonical(parent)===r.payload&&sha(r.payload)===r.payload_sha256&&
  Number.isInteger(index)&&roles.includes(role)&&canonical({index,id:role,role})===r.task_input&&r.task_type===assemblyPropOperation&&
  r.worker_type===workerType&&r.task_key===stageKey(index)&&taskId===assemblyPropTaskId(officialRequestId,index)&&
  r.depends_on_task_id===(index?assemblyPropTaskId(officialRequestId,index-1):null)&&
  Object.keys(r).filter(k=>k.startsWith('depends_on_task_id_')).every(k=>r[k]===null)&&
  supported.includes(parent.propKind)&&bounded(parent.name,480)&&bounded(parent.requirements,12000,true)&&bundle.test(bundleId));
 return {r,parent,p:{bundleId,parentId:officialRequestId,index,id:role,role,name:parent.name,propKind:parent.propKind,requirements:parent.requirements}};
}

function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const res=fn();db.exec('COMMIT');return res;}catch(e){db.exec('ROLLBACK');throw e;}
}

// This is an editable design brief, not a second output contract. Keep
// construction details for both stages, but remove explicit sheet-layout
// statements from the original only. They still apply to the sheet.
function assemblyPropStageBrief(requirements,sheet){
 if(sheet)return requirements;
 return requirements.split(/(?<=[.!?。])\s+|\r?\n/).filter(sentence=>
  !/(?:파츠\s*시트로\s*다시\s*그|^\s*시트\s*(?:왼쪽|오른쪽)|^\s*(?:sprite\s*)?sheet\s+(?:layout|left|right)|^\s*(?:draw|create|render)\s+(?:exactly\s+)?(?:one\s+|a\s+)?(?:two[- ]cell\s+)?(?:sprite\s*)?sheet\b)/iu.test(sentence)
 ).join(' ');
}

// Switch only from the exact canonical master bound by PDS, never from the title
// or from arbitrary instructions in the design request.
export function isOrthographicAssemblyMaster(markdown){
 const section=/^## 직교 전개 규격[ \t]*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/mu.exec(markdown??'');
 return /\bassembly-prop-orthographic-v1\b/u.test(section?.[1]??'');
}
function orthographicAssemblyPrompt(p,requirements,part){
 const sheet=p.role==='sprite-sheet';
 const rules=sheet
  ?'Render one 3:1 transparent PNG with two detached flat ORTHOGRAPHIC ELEVATIONS of the exact referenced piece. LEFT = front elevation; RIGHT = its pure 90-degree side elevation. Face each surface square-on, at infinite camera distance. No perspective convergence; never show a second face, corner sliver, top face, floor or the inside of a saw-cut. The two parts are not turned or joined in the image. Match the same vertical size with identical highest and lowest Y coordinates, a common ground baseline and attachment heights, and an identical pixels-per-unit scale. Allow only real physical differences in face width. Fit each silhouette inside its outer third; the entire center third is empty alpha, including antialiased fringes. '
  :'Render only ONE orthographic FRONT ELEVATION of the isolated piece, square-on at infinite camera distance. Straight horizontal and vertical edges, no perspective or three-quarter view, no side, top or second face visible. This is the front master; do not make a sheet or draw an exploded view yet. Use the single pinned background only for color, paint texture and material, never for viewpoint or scenery. ';
 const piece=part?.object??{roof:'the detached Korean roof part alone',pillar:'one straight aged square wooden column on its single matching square stone plinth, with no gate or roof',wall:'one detached low Korean compound wall module',house:'one detached Korean hanok building module'}[p.propKind];
 const materialBrief=requirements.replace(/목재 절단면/gu,'목재 바깥면');
 const stageBrief=sheet?materialBrief:materialBrief.split(/(?<=[.!?。])\s+|\r?\n/u).filter(s=>
  !/(?:측면은|옆면은|한쪽 면의|두 면의|측면과|측면에서|side (?:view|elevation)|both views)/iu.test(s)
 ).join(' ');
 return rules+'Depict '+piece+'. Match the restrained painted game art, not a technical drawing or line art. Genuine alpha outside the silhouette; no title, film frame, labels, rulers, guide lines, tables, dimensions, diagram symbols, ground, attached scenery or shadows outside the silhouette.\n[Prop construction and materials]\n'+assemblyPropStageBrief(stageBrief,sheet);
}
export function assemblyPropImagePrompt(p,masterMarkdown){
 const {part,requirements}=structuralPartBrief(p.propKind,p.requirements);
 if(isOrthographicAssemblyMaster(masterMarkdown))return orthographicAssemblyPrompt(p,requirements,part);
 const sheet=p.role==='sprite-sheet';
 const framing=sheet?
  'Draw exactly one landscape two-cell sprite sheet. Use two equal columns on a single transparent horizontal canvas; compose the parts as two visibly detached islands, never as a connected panorama or an overall view. Optically center the left fixed-view silhouette near x=22% and the right angled depth-return part near x=78%; the right is a part, not a second whole object. Keep every pixel of the left silhouette within x=4–39% and the right within x=61–96%. Reserve the entire middle fifth (x=40–60%) as absolutely empty alpha-zero space from top to bottom, including antialiased edges, wisps, specks, shadows and ground. Make both parts smaller together if necessary, never using the middle fifth for a roof overhang, beam, paving or connecting stroke. The zones are placement instructions only; do not draw boxes or marks. Both parts must be nonempty with full silhouettes and the same pixels-per-unit, matched seam height, baseline and junctions. The pinned reference is the exact approved original for this sheet; keep the same identifiable construction, profile, palette and proportions, do not make a new design. ':
  'Draw one complete isolated structural prop as a readable dimensional original, not a sprite sheet or montage. Use a three-quarter view that explains its construction and intended joining faces. The pinned background layer is a style reference for palette, light, brushwork and material edges only; do not copy its composition or draw scenery. ';
 const legacy=sheet?kindRule[p.propKind]:({
  roof:'Use one small traditional Korean gate roof with a readable triangular gable and tiled depth return, including mounting beam but no pillars.',
  pillar:'Show one complete aged wood pillar and its square stone plinth, with its front and shallow return visible.',
  wall:'Show one section of low stone-and-plaster compound wall with dark tile coping, including its end return.',
  house:'Show one abandoned Korean hanok in coherent three-quarter view, including its facade, visible side, roof, and foundation.',
 }[p.propKind]);
 const typeDetail=part
  ?(sheet?'This request renders one independent part, not the whole building: '+part.object+'. Left cell: '+part.fixed+'. Right cell: '+part.depth+'. The two images describe different surfaces of that one part.':'Show '+part.object+'.')
  :legacy;
 // A multipart sheet has a different canvas from its source original or its
 // in-game sprite size. Do not let the source aspect/target pixel brief become
 // a second layout instruction on the sheet render.
 const restrictedSheet=sheet&&part;
 const sheetFraming=restrictedSheet
  ?'Create one 3:1 transparent landscape sheet with exactly two disconnected views, not the finished object. Keep the center third completely transparent, x=33–67%, at every y. Fit the whole left view inside the first third and the whole right view inside the last third. Do not bridge them or paste the reference composition. A short side only belongs on the right. This canvas is wider than the reference by design. Fit both views at the same scale with ample padding, rather than trying to fill any cell. The reference defines this one component and its silhouette, material, proportions and palette. '
  :framing;
 const stageBrief=restrictedSheet?requirements.split(/(?<=[.!?。])\s+|\r?\n/u).filter(sentence=>
  !/(?:생성 해상도 설계|숫자는 투명 여백|제공되는 생성 규격|시트 왼쪽|파츠 시트로 다시)/u.test(sentence)
 ).join(' '):requirements;
 return sheetFraming+typeDetail+' Use genuine transparent RGBA outside the object, including all margins. No ground plane, scenery, shadows on the canvas, UI, dividers, guides, labels, text, grids, framing or decorations outside the object. Use a restrained painterly finish.\n[Prop construction and materials]\n'+assemblyPropStageBrief(stageBrief,sheet);
}

function publicationMatches(receipt,p,encoded,shape){
 return exact(receipt,['schemaVersion','status','parentId','bundleId','index','path','sha256','originalSha256','masterSha256','width','height','alpha'])&&
  receipt.schemaVersion==='ngs.prop-assembly-published.v1'&&receipt.status==='published'&&
  ['parentId','bundleId','index','originalSha256','masterSha256'].every(k=>receipt[k]===p[k])&&
  ['width','height','alpha'].every(k=>receipt[k]===shape[k])&&receipt.path===resultRef(p)&&receipt.sha256===encoded.sha256;
}

export async function runAssemblyPropImage({dbPath,officialRequestId,taskId,pds,renderAssemblyProp,signal}){
 check(official.test(officialRequestId)&&id.test(taskId)&&typeof renderAssemblyProp==='function'&&
  ['readAssemblyProp','publishAssemblyProp','reconcileAssemblyProp','recoverAssemblyProp'].every(k=>typeof pds?.[k]==='function'));
 if(signal?.aborted)return {state:'not_claimable',taskId};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const target={officialRequestId,taskId};
  const claimed=tx(db,()=>{
   const c=candidate(db,target);if(!c)return null;
   const claimStamp=Math.max(Date.now(),c.r.updated_at+1),owner=hasPortraitReadOwner(db);
   check(Number.isSafeInteger(claimStamp)&&claimStamp<Number.MAX_SAFE_INTEGER&&c.r.registered_at<=claimStamp);
   check(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}${owner?',portrait_read_owner_pid=?':''}
     WHERE task_id=? AND official_request_id=? AND updated_at=? AND result_ref IS NULL AND ${workflowTaskEligibleSql(db)}`)
    .run(claimStamp,...(owner?[process.pid]:[]),taskId,officialRequestId,c.r.updated_at).changes===1);
   return {...c,owner,claim:{officialRequestId,taskId,projectId:'binari',payloadSha256:c.r.payload_sha256,claimStamp}};
  });
  if(!claimed)return {state:'not_claimable',taskId};
  const {claim}=claimed;
  let owner=claimed.owner,sent=false;
  const current=()=>check(candidate(db,target,claim.claimStamp)?.r.payload===claimed.r.payload);
  try{
   const bound=await pds.readAssemblyProp(claim,signal);
   const {input:p,design,reference}=bound??{};
   check(exact(bound,['input','design','reference'])&&exact(p,[...Object.keys(claimed.p),'originalSha256','masterSha256'])&&
    Object.entries(claimed.p).every(([k,v])=>p[k]===v)&&hash.test(p.masterSha256)&&
    (p.index?hash.test(p.originalSha256):p.originalSha256===null)&&
    exact(design,['categoryId','markdown','sha256'])&&design.categoryId===assemblyPropMaster&&design.sha256===p.masterSha256&&
    bounded(design.markdown,24000)&&design.markdown.startsWith(masterHeading)&&sha(design.markdown)===design.sha256);
   const expectedRef=p.index?p.originalSha256:claimed.parent.reference?.sha256;
   check(exact(reference,['sha256','assetId','base64'])&&hash.test(expectedRef)&&reference.sha256===expectedRef&&
    reference.assetId===expectedRef+'.png'&&bounded(reference.base64,4*Math.ceil(assemblyPngMax/3)));
   const refBytes=Buffer.from(reference.base64,'base64');
   check(sha(refBytes)===expectedRef&&refBytes.toString('base64')===reference.base64);
   inspectAssemblyPng(refBytes,{role:p.index?'original':'reference'});
   current();signal?.throwIfAborted();
   const png=await renderAssemblyProp({title:p.name,propKind:p.propKind,role:p.role,prompt:assemblyPropImagePrompt(p,design.markdown),
     design,reference},{signal});
   const shape=inspectAssemblyPng(png,{role:p.role,alignedElevations:p.propKind==='pillar'&&isOrthographicAssemblyMaster(design.markdown)}),encoded={sha256:sha(png),base64:png.toString('base64')};
   check(encoded.sha256!==expectedRef,'PROP_ASSEMBLY_RENDER_DUPLICATED_REFERENCE');
   current();signal?.throwIfAborted();
   if(owner){check(await settleFailure(()=>finishPortraitRead(db,claim)));owner=false;}
   sent=true;
   let proof;
   try{const r=await pds.publishAssemblyProp(claim,encoded);if(publicationMatches(r,p,encoded,shape))proof=r;}catch{}
   if(!proof){
    try{const r=await pds.reconcileAssemblyProp(claim,signal);if(publicationMatches(r,p,encoded,shape))proof=r;}catch{}
   }
   if(!proof){
    try{
     const recovery=await pds.recoverAssemblyProp(claim,signal);
     if(recovery?.state==='already_published'&&publicationMatches(recovery.receipt,p,encoded,shape))proof=recovery.receipt;
     if(recovery?.state==='failed'&&recovery.taskId===taskId)
      return {state:'failed',taskId,code:'PROP_ASSEMBLY_SAVE_REJECTED'};
    }catch{}
   }
   if(!proof){
    const row=db.prepare('SELECT status FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId);
    if(row?.status==='failed')return {state:'failed',taskId,code:'PROP_ASSEMBLY_SAVE_REJECTED'};
    return {state:'save_unconfirmed',taskId,code:'PROP_ASSEMBLY_SAVE_UNCONFIRMED'};
   }
   await retrySqliteBusy(()=>tx(db,()=>{
    current();
    check(db.prepare(`UPDATE workflow_tasks SET status='completed',result_ref=?,updated_at=?${saveReservationClearSql(db)}
     WHERE task_id=? AND official_request_id=? AND status='running' AND result_ref IS NULL AND updated_at=?`)
     .run(proof.path,Math.max(Date.now(),claim.claimStamp+1),taskId,officialRequestId,claim.claimStamp).changes===1);
   }),taskId);
   return {state:'completed',taskId,resultRef:proof.path};
  }catch(error){
   if(sent)return {state:'save_unconfirmed',taskId,code:'PROP_ASSEMBLY_SAVE_UNCONFIRMED'};
   const failed=await settleFailure(()=>owner?finishPortraitRead(db,claim,{failed:true,error}):markWorkflowTaskFailed(db,{...claim,workerType,error}));
   const code=/^(?:PROP_ASSEMBLY|WORKFLOW_IMAGE)_[A-Z0-9_]{1,80}$/u.test(error?.message)?error.message:'PROP_ASSEMBLY_IMAGE_FAILED';
   return {state:failed?'failed':'not_claimable',taskId,code};
  }
 }finally{db.close();}
}
