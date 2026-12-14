/** Story generation authors a typed script. PDS owns metadata publication and completion. */
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {mapFields as exact,mapCanonical as canonical,officialId} from './map-contract.mjs';
import {assertDatabasePath,protectSchema,documentTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';
import {executeTypedCodexDocument,REPRESENTATIVE_CODEX_PATH} from './representative-renderer.mjs';
import {storyTypes,storyStage,storyRef,storyRequestId,storyCharacterParent,validStoryScript,validStoryRequest} from './story-contract.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'};
const validMarkdown=v=>typeof v==='string'&&Boolean(v.trim())&&v.isWellFormed()&&
 !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v)&&Buffer.byteLength(v)<=40*1024;
const outputSchema=object({script:object({
 roles:{type:'array',items:object({id:string,label:string,description:string})},
 beats:{type:'array',items:object({id:string,kind:{type:'string',enum:['dialogue','direction','cinematic']},roleId:{type:['string','null']},text:string,direction:string})},
})});
const outcomes=new Set(['cancelled','timeout','output_limit','invalid_output','invalid_event','start_failed','turn_failed','turn_interrupted','invalid_schema']);
const proof=new Set(['STORY_REVISION_OR_PIN_CONFLICT','STORY_NPC_PLAN_UNAVAILABLE','DOCUMENT_PDS_CONNECT_REFUSED_BEFORE_SEND']);
// Main-story generation and regeneration share one Markdown output contract.
export function validMainStoryCastFormat(markdown){
 if(!validMarkdown(markdown))return false;
 const lines=markdown.split(/\r?\n/u);
 const headings=lines.flatMap((line,i)=>/^##[ \t]+등장인물[ \t]*$/u.test(line)?[i]:[]);
 if(headings.length!==1)return false;
 const start=headings[0]+1,next=lines.findIndex((line,i)=>i>=start&&/^#{1,6}[ \t]+/u.test(line));
 const roster=lines.slice(start,next<0?undefined:next).map(line=>line.trim()).filter(Boolean);
 if(roster.length===1&&roster[0]==='- 없음')return true;
 const names=new Set();
 return roster.length>0&&roster.every(line=>{
  const m=/^- ([^:]{1,40}): (.{1,100})$/u.exec(line);
  if(!m||m[1]!==m[1].trim()||m[2]!==m[2].trim()||names.has(m[1]))return false;
  names.add(m[1]);return true;
 });
}

const narrativeChild=(item,kind)=>item&&officialId(item.id)&&typeof item.title==='string'&&
 (kind!=='dialogue'||officialId(item.chapterId))&&
 exact(item,['id','title',...(kind==='dialogue'?['chapterId']:[]),Object.hasOwn(item,'markdown')?'markdown':'script'])&&
 (Object.hasOwn(item,'markdown')?validMarkdown(item.markdown):validStoryScript(item.script));
const narrativeReference=(ref,kind)=>{
 if(!ref||ref.kind!==kind||typeof ref.title!=='string')return false;
 if(kind==='story')return exact(ref,['kind','title','markdown','chapters','dialogues'])&&validMarkdown(ref.markdown)&&
  Array.isArray(ref.chapters)&&ref.chapters.every(item=>narrativeChild(item,'chapter'))&&
  Array.isArray(ref.dialogues)&&ref.dialogues.every(item=>narrativeChild(item,'dialogue'));
 if(kind.startsWith('character-')||kind==='chapter'&&Object.hasOwn(ref,'markdown'))
  return exact(ref,['kind','title','markdown'])&&validMarkdown(ref.markdown);
 return exact(ref,['kind','title','script'])&&validStoryScript(ref.script);
};

export const isStoryAuthoringOperation=operation=>operation!==storyTypes[1]&&storyTypes.includes(operation);

export function createStoryRenderer({execute=executeTypedCodexDocument,codexPath=REPRESENTATIVE_CODEX_PATH}={}){
 return async (input,{signal}={})=>{
  const mode=input.designMode;
  const guide=await readFile(new URL(mode==='chapter'?'./guides/story-chapter-markdown.md':mode==='main'?'./guides/story-main-markdown.md':mode?.startsWith('character-')?'./guides/character-markdown.md':mode==='prop-overview'?'./guides/prop-overview.md':'./guides/story-script.md',import.meta.url),'utf8');
  if(mode==='main'||mode==='chapter'||mode==='prop-overview'||mode?.startsWith('character-')){
   const result=await execute({codexPath,signal,prompt:guide+'\n\n'+JSON.stringify(input),outputSchema:object({markdown:string})});
   if(!exact(result,['markdown'])||!(mode==='main'?validMainStoryCastFormat(result.markdown):validMarkdown(result.markdown)))throw Error('STORY_CLI_OUTPUT_INVALID');
   return result;
  }
  const format=mode==='dialogue'?['dialogue','direction']:mode?.startsWith('character-')?['direction']:['direction','cinematic'];
  const schema=structuredClone(outputSchema);
  if(mode)schema.properties.script.properties.beats.items.properties.kind.enum=format;
  const result=await execute({codexPath,signal,prompt:guide+'\n\n'+JSON.stringify(input),outputSchema:schema});
  return result;
 };
}

export async function runStoryFromPath({dbPath,officialRequestId,taskId,pds,operation,render,signal}){
 if(!storyTypes.includes(operation)||!officialId(officialRequestId)||
    taskId!=='workflow.task.'+sha(canonical([officialRequestId,storyStage])))throw Error('STORY_TASK_INVALID');
 if(signal?.aborted)return {state:'stopping'};
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');protectSchema(db);
  const scope=[taskId,officialRequestId,storyStage,operation];
  const columns=new Set(db.prepare('PRAGMA table_info(workflow_tasks)').all().map(c=>c.name));
  const dependencies=[2,3,4,5].filter(n=>columns.has('depends_on_task_id_'+n));
  const extra=dependencies.map(n=>' AND t.depends_on_task_id_'+n+' IS NULL').join('');
  const immutable="task_id=? AND official_request_id=? AND task_key=? AND task_type=? AND worker_type='document' AND depends_on_task_id IS NULL AND result_ref IS NULL";
  let claim,p;
  db.exec('BEGIN IMMEDIATE');
  try{
   const row=db.prepare(`SELECT t.task_input,r.payload,r.payload_sha256,t.updated_at,r.registered_at,r.schema_version
    FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
    WHERE ${immutable.replace('official_request_id=?','t.official_request_id=?')}${extra}
    AND r.project_id='binari' AND r.request_type=t.task_type AND r.state='planned' AND r.reason IS NULL AND ${documentTaskEligibleSql(db)}`).get(...scope);
   if(!row){db.exec('COMMIT');return {state:'not_claimable',taskId};}
   p=JSON.parse(row.payload);
   if(row.schema_version!==p?.schemaVersion||row.task_input!==row.payload||!validStoryRequest(p,operation)||
      canonical(p)!==row.payload||sha(row.payload)!==row.payload_sha256)throw Error('STORY_TASK_BINDING_INVALID');
   const claimStamp=Math.max(Date.now(),row.updated_at+1,row.registered_at);
   if(!Number.isSafeInteger(claimStamp)||claimStamp>=Number.MAX_SAFE_INTEGER)throw Error('STORY_TASK_BINDING_INVALID');
   if(db.prepare(`UPDATE workflow_tasks SET status='running',updated_at=?,${workflowTaskRetrySetSql}
     WHERE ${immutable} AND updated_at=?`).run(claimStamp,...scope,row.updated_at).changes!==1)throw Error('STORY_CLAIM_CHANGED');
   claim={taskId,officialRequestId,projectId:'binari',claimStamp,payloadSha256:row.payload_sha256};
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  const isCharacter=operation===storyTypes[4];
  const isProp=operation===storyTypes[5];
  const resultRef=storyRef(storyRequestId(p,officialRequestId),isCharacter,storyCharacterParent(p),p.design,isProp);
  const current=()=>db.prepare('SELECT status,result_ref FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId);
  const complete=v=>v?.status==='completed'&&v.result_ref===resultRef;
  let stage='render';
  try{
   signal?.throwIfAborted();
   const main=operation===storyTypes[0]||operation===storyTypes[2],referenceEdit=Object.hasOwn(p,'backgroundReferences')||Object.hasOwn(p,'propReferences')||Object.hasOwn(p,'characterReferences')||Object.hasOwn(p,'storyReferences')||Object.hasOwn(p,'propDocumentReferences')||isCharacter&&p.action==='link-npc'||isProp&&p.action==='link-images';
   const chapterMd=operation===storyTypes[3]&&p.design.kind==='chapter';
   let content=referenceEdit?{}:{script:p.script};
  if(isProp&&!referenceEdit){
   stage='context';
   const context=await pds.readStoryContext(claim,signal);
   if(!exact(context,['priorMarkdown'])||(p.source?!validMarkdown(context.priorMarkdown):context.priorMarkdown!==null))
    throw Error('STORY_CLI_OUTPUT_INVALID');
   stage='render';
   content=await render({designMode:'prop-overview',title:p.title,intent:p.intent,priorMarkdown:context.priorMarkdown},{signal});
  }else if(operation!==storyTypes[1]&&!referenceEdit){
   stage='guide';
   const guide=await pds.readStoryGuide(claim,signal);
   if(!exact(guide,['sha256','markdown'])||typeof guide.markdown!=='string'||!guide.markdown.trim()||
      Buffer.byteLength(guide.markdown)>12000||guide.sha256!==sha(guide.markdown))throw Error('STORY_AUTHORING_GUIDE_UNAVAILABLE');
   stage='context';
   const revise=operation===storyTypes[2],derived=operation===storyTypes[3];
   const hasContext=chapterMd||Object.hasOwn(p,'cast')||Object.hasOwn(p,'references');
   const context=hasContext?await pds.readStoryContext(claim,signal):null;
   if(chapterMd){
    if(!exact(context,['mainStory','priorMarkdown'])||!validMarkdown(context.mainStory?.markdown)||
       (p.storyId?!validMarkdown(context.priorMarkdown):context.priorMarkdown!==null))throw Error('STORY_CLI_OUTPUT_INVALID');
   }else if(hasContext){
    const ids=new Set((p.cast??[]).map(x=>x.npcId).filter(Boolean));
    if(!exact(context,[...(derived?['mainStory','chapter','npcs']:revise?['title','intent','priorMarkdown','npcs']:['npcs']),...(p.references?['continuity']:[])])||!Array.isArray(context.npcs)||
       context.npcs.length!==ids.size||!context.npcs.every(x=>ids.delete(x?.npcId))||
       derived&&(!validMarkdown(context.mainStory?.markdown)||(p.design.kind==='dialogue'?!(validMarkdown(context.chapter?.markdown)||validStoryScript(context.chapter?.script)):context.chapter!==null))||
       revise&&!validMarkdown(context.priorMarkdown)||
       p.references&&(!Array.isArray(context.continuity)||context.continuity.length!==p.references.length||
        !context.continuity.every((ref,i)=>narrativeReference(ref,p.references[i].kind))))throw Error('STORY_NPC_PLAN_UNAVAILABLE');
   }
   stage='render';
   const characterContext=isCharacter?await pds.readStoryContext(claim,signal):null;
   if(isCharacter&&(!exact(characterContext,['priorCharacter','seedNpc'])||p.source&&!validMarkdown(characterContext.priorCharacter?.markdown)))
    throw Error('STORY_CLI_OUTPUT_INVALID');
   const input=isCharacter?{...characterContext,title:p.title,intent:p.intent,designMode:p.action==='regenerate-plan'?'character-plan-revise':p.action==='plan'?'character-plan':'character-overview'}:revise?{...context,instructions:p.instructions,designMode:'main'}:{title:p.title,intent:p.intent,...(context??{}),designMode:p.design?.kind??'main'};
   content=await render({...input,...(!main&&p.cast?{cast:p.cast}:{}),authoringGuide:guide},{signal});
   if(!main&&p.cast){
    if(!Array.isArray(content?.script?.roles)||!p.cast.every(r=>content.script.roles.some(role=>role?.id===r.id)))
     throw Error('STORY_CLI_OUTPUT_INVALID');
    const labels=new Map(p.cast.map(r=>[r.id,r.label]));
    content={...content,script:{...content.script,roles:content.script.roles.map(r=>labels.has(r?.id)?{...r,label:labels.get(r.id)}:r)}};
   }
  }
   if(referenceEdit?!exact(content,[]):(main||isCharacter||isProp||chapterMd)?(!exact(content,['markdown'])||!validMarkdown(content.markdown)):(!exact(content,['script'])||!validStoryScript(content.script)))throw Error('STORY_CLI_OUTPUT_INVALID');
   if(operation===storyTypes[3]&&!chapterMd){
    const kinds=content.script.beats.map(b=>b.kind);
    const submitted=new Set(p.cast.map(r=>r.id));
    if(!kinds.includes('dialogue')||kinds.includes('cinematic')||content.script.roles.some(r=>!submitted.has(r.id)))throw Error('STORY_CLI_OUTPUT_INVALID');
   }
   signal?.throwIfAborted();
   stage='publish';
   const ack=await pds.publishStory(claim,content,signal);
   if(!exact(ack,['ok','resultRef'])||ack.ok!==true||ack.resultRef!==resultRef||!complete(current()))throw Error('STORY_SAVE_NOT_CONFIRMED');
   return {state:'completed',taskId,resultRef};
  }catch(e){
   const row=current();
   if(complete(row))return {state:'completed',taskId,resultRef};
   const failureCode=proof.has(e?.message)?e.message:e?.message==='STORY_CLI_OUTPUT_INVALID'?e.message:
    stage==='guide'?'STORY_AUTHORING_GUIDE_UNAVAILABLE':stage==='context'?'STORY_NPC_PLAN_UNAVAILABLE':stage==='render'?'STORY_CLI_FAILED':'STORY_SAVE_NOT_CONFIRMED';
   // Missing/invalid ack does not authorize overwriting a live PDS reservation or retrying a publication.
   const result={taskId,code:failureCode,stage,...(outcomes.has(e?.codexOutcome)?{codexOutcome:e.codexOutcome}:{}),
    ...(Number.isInteger(e?.pdsHttpStatus)&&e.pdsHttpStatus>=400&&e.pdsHttpStatus<=599?{pdsHttpStatus:e.pdsHttpStatus}:{})};
   if(row?.status==='failed')return {state:'failed',...result};
   if(stage==='publish'&&!proof.has(e?.message))return {state:'requires_reconciliation',...result};
   const failed=markWorkflowTaskFailed(db,{...claim,workerType:'document',error:['guide','context'].includes(stage)?Error(failureCode):e});
   return {state:failed?'failed':'not_claimable',...result};
  }
 }finally{db.close();}
}
