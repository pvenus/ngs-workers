import {renderTtsDialogue,exactTtsCuePrefix,validateTaggedDialogue} from './tts-performance.mjs';
import {ttsVoiceType,ttsDialogueType,ttsTypes,ttsRef,ttsSchema,ttsTask,buildTtsPlan} from './vendor/planner/audio-tts-envelope.mjs';
import {renderTtsPerformance} from './tts-performance.mjs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {buildPlan,exact} from './vendor/planner/planner.mjs';
import {canonical} from './vendor/planner/envelope.mjs';
import {audioEffectType,audioEffectTask,audioEffectRef} from './vendor/planner/audio-effect-envelope.mjs';
import {audioSeparateType,audioSeparateTaskKey} from './vendor/planner/audio-separate-envelope.mjs';
import {audioKind,audioRequestType,audioTaskKey} from './vendor/planner/audio-generate-envelope.mjs';
import {assertDatabasePath,protectSchema,markWorkflowTaskFailed,workflowTaskEligibleSql,workflowTaskRetrySetSql} from './workflow-ready.mjs';
import {validateCaption,validateGeneratedLyrics} from './bgm-caption.mjs';
import {validateWavWithDuration} from './audio-wav.mjs';

const WORKER='audio';
// The request already admitted before independent VoiceDesign must not reach
// the new engine or starve fresher work. Planner owns terminal acknowledgement.
const retiredVoiceReason='WORKFLOW_TTS_VOICE_NPC_BINDING_RETIRED';
const retiredVoicePayload=`CASE WHEN r.schema_version='${ttsSchema[ttsVoiceType]}' AND json_valid(r.payload)
 THEN json_type(r.payload,'$.npcId') IS 'text' ELSE 0 END`;
const taskPattern=/^workflow\.task\.[a-f0-9]{64}$/u;
const requestPattern=/^request\.official\.[a-f0-9]{64}$/u;
const shaPattern=/^[a-f0-9]{64}$/u;
const sourceText=(value,max)=>typeof value==='string'&&value.isWellFormed()&&value.trim().length>0&&
 Buffer.byteLength(value,'utf8')<=max&&!value.includes('\x00');
const check=(pass,code)=>{if(!pass)throw Error(code);};
const cancelled=signal=>check(!signal?.aborted,'AUDIO_CANCELLED');
export class AudioDefinitelyRejected extends Error{}
export function nextAudioFromPath(dbPath,{generate=true,separate=false,effect=false,ttsVoice=false,ttsDialogue=false}={}){
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{
  protectSchema(db);
  return db.prepare(`SELECT t.task_id AS taskId,t.official_request_id AS officialRequestId
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE r.state='planned' AND ${workflowTaskEligibleSql(db, 't')} AND t.result_ref IS NULL
    AND t.worker_type=? AND t.depends_on_task_id IS NULL AND (
     (? AND r.request_type=? AND t.task_type=? AND t.task_key=? AND
      (CASE WHEN json_valid(t.task_input) THEN json_extract(t.task_input,'$.kind') END)=?) OR
     (? AND r.request_type=? AND t.task_type=? AND t.task_key=?) OR
     (? AND r.request_type=? AND t.task_type=? AND t.task_key=?) OR
     (? AND r.request_type=? AND t.task_type=? AND t.task_key=? AND NOT (${retiredVoicePayload})) OR
     (? AND r.request_type=? AND t.task_type=? AND t.task_key=?))
   ORDER BY r.registered_at,t.official_request_id,t.task_id LIMIT 1`).get(WORKER,
    +generate,audioRequestType,audioRequestType,audioTaskKey,audioKind,+separate,audioSeparateType,audioSeparateType,audioSeparateTaskKey,
    +effect,audioEffectType,audioEffectType,audioEffectTask,
    +ttsVoice,ttsVoiceType,ttsVoiceType,ttsTask[ttsVoiceType],+ttsDialogue,ttsDialogueType,ttsDialogueType,ttsTask[ttsDialogueType])??null;
 }finally{db.close();}
}
export function audioResultRef(projectId,officialRequestId,effect=false){
 check(projectId==='binari'&&requestPattern.test(officialRequestId),'AUDIO_RESULT_SCOPE');
 if(effect)return audioEffectRef(officialRequestId);
 return 'canonical-files/'+projectId+'/audio/'+officialRequestId+'/metadata.json';
}
function tx(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const r=fn();db.exec('COMMIT');return r;}
 catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
}
function selected(db,taskId,requestId,state,stamp){
 const eligible=state==='eligible';
 const row=db.prepare("SELECT * FROM workflow_runs WHERE official_request_id=? AND state='planned'").get(requestId);
 const task=db.prepare(`SELECT t.* FROM workflow_tasks t WHERE task_id=? AND official_request_id=?${eligible?` AND ${workflowTaskEligibleSql(db, 't')}`:''}`).get(taskId,requestId);
 if(!row||!task||(!eligible&&task.status!==state)||(stamp!==undefined&&task.updated_at!==stamp)||
  task.worker_type!==WORKER||task.result_ref!==null||task.depends_on_task_id!==null)return null;
 const separate=row.request_type===audioSeparateType,effect=row.request_type===audioEffectType;
 const tts=ttsTypes.includes(row.request_type)?row.request_type:null;
 const [type,key]=tts?[tts,ttsTask[tts]]:separate?[audioSeparateType,audioSeparateTaskKey]:
  effect?[audioEffectType,audioEffectTask]:[audioRequestType,audioTaskKey];
 if(row.request_type!==type||task.task_type!==type||task.task_key!==key)return null;
 const payload=JSON.parse(row.payload);
 const plan=(tts?buildTtsPlan:buildPlan)({officialRequestId:requestId,projectId:row.project_id,requestType:row.request_type,
  schemaVersion:row.schema_version,payload,payloadSha256:row.payload_sha256,status:'registered',registeredAt:row.registered_at});
 const [target,...others]=plan.tasks;
 check(others.length===0&&target?.id===taskId&&target.type===type&&target.key===key&&
  target.workerType===WORKER&&target.dependsOn===null&&canonical(target.input)===task.task_input&&
  plan.payload===row.payload,'AUDIO_TASK_BINDING_INVALID');
 const stage=effect&&Boolean(db.prepare(`SELECT 1 FROM workflow_tasks WHERE official_request_id=? AND
  task_key='audio_effect_trim' AND task_type='audio.effect.trim' AND worker_type='postprocess' AND depends_on_task_id=?`).get(requestId,taskId));
 return {row,task,payload,separate,effect,stage,tts};
}
function sameClaim(db,claim,found){
 const current=selected(db,claim.taskId,claim.officialRequestId,'running',claim.claimStamp);
 check(current&&canonical(current.row)===canonical(found.row),'AUDIO_CLAIM_CHANGED');
}
function captionInput(payload,source){
 check(exact(source,['conceptId','sectionSha256','title','content'])&&source.conceptId===payload.conceptId&&
  shaPattern.test(source.sectionSha256)&&sourceText(source.title,600)&&sourceText(source.content,256*1024),'AUDIO_MASTER_SOURCE_INVALID');
 if(payload.conceptId==='direct')check(source.title==='직접 입력'&&source.content===payload.conceptText&&
  source.sectionSha256===createHash('sha256').update(payload.conceptText,'utf8').digest('hex'),'AUDIO_MASTER_SOURCE_INVALID');
 return Object.freeze({masterConcept:{title:source.title,content:source.content},
  request:{title:payload.title,brief:payload.brief,durationSeconds:payload.durationSeconds,
   vocalMode:payload.text||payload.lyricsRequest?'use supplied vocal text only':'instrumental'}});
}
export async function runAudioFromPath({dbPath,taskId,officialRequestId,pds,adapters,composeCaption,composeLyrics,composeTts,composeDialogue,guidedDialogue=false,signal}){
 check(typeof taskId==='string'&&taskPattern.test(taskId)&&typeof officialRequestId==='string'&&requestPattern.test(officialRequestId),'AUDIO_IDS_REQUIRED');
 check(pds&&typeof pds==='object'&&adapters&&typeof adapters==='object'&&
  Object.keys(adapters).every(k=>[audioKind,'separate','effect','ttsVoice','ttsDialogue'].includes(k)&&typeof adapters[k]==='function')&&
  (!Object.hasOwn(adapters,audioKind)||(typeof pds.read==='function'&&typeof pds.publish==='function'&&typeof composeCaption==='function'))&&
  (!Object.hasOwn(adapters,'separate')||(typeof pds.readSeparate==='function'&&typeof pds.publishSeparate==='function'))&&
  (!Object.hasOwn(adapters,'ttsVoice')||(typeof pds.publishTts==='function'&&typeof pds.readTtsVoice==='function'&&typeof composeTts==='function'))&&
  (!Object.hasOwn(adapters,'ttsDialogue')||(typeof pds.readTts==='function'&&typeof pds.publishTtsDialogue==='function'&&typeof composeDialogue==='function'))&&
  (!Object.hasOwn(adapters,'effect')||typeof pds.publishEffect==='function'||typeof pds.stageEffect==='function'),'AUDIO_PORTS_REQUIRED');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  if(signal?.aborted)return {state:'stopping'};
  const admitted=tx(db,()=>{
   const retired=db.prepare(`SELECT 1 FROM workflow_tasks t JOIN workflow_runs r USING (official_request_id)
    WHERE r.state='planned' AND t.task_id=? AND t.official_request_id=? AND r.request_type=?
     AND t.task_type=? AND t.task_key=? AND t.worker_type=? AND t.status IN ('pending','failed')
     AND t.depends_on_task_id IS NULL AND t.result_ref IS NULL AND (${retiredVoicePayload})`)
    .get(taskId,officialRequestId,ttsVoiceType,ttsVoiceType,ttsTask[ttsVoiceType],WORKER);
   if(retired)return {retired:true};
   const found=selected(db,taskId,officialRequestId,'eligible');
   if(!found)return null;
   const kind=found.tts?(found.tts===ttsVoiceType?'ttsVoice':'ttsDialogue'):found.separate?'separate':found.effect?'effect':found.payload.kind;
   if(!Object.hasOwn(adapters,kind))return {unavailable:true,kind};
   const claimStamp=Math.max(Date.now(),found.task.updated_at+1);
   check(Number.isSafeInteger(claimStamp)&&claimStamp<Number.MAX_SAFE_INTEGER,'AUDIO_CLAIM_STAMP_INVALID');
   check(db.prepare(`UPDATE workflow_tasks AS t SET status='running',updated_at=?, ${workflowTaskRetrySetSql}
    WHERE task_id=? AND official_request_id=? AND ${workflowTaskEligibleSql(db, 't')} AND result_ref IS NULL AND updated_at=?`)
    .run(claimStamp,taskId,officialRequestId,found.task.updated_at).changes===1,'AUDIO_CLAIM_CHANGED');
   return {found,claim:Object.freeze({officialRequestId,taskId,projectId:found.row.project_id,payloadSha256:found.row.payload_sha256,claimStamp})};
  });
  if(!admitted)return {state:'not_claimable',taskId};
  if(admitted.retired)return {state:'not_claimable',taskId,code:retiredVoiceReason};
  if(admitted.unavailable)return {state:'provider_unavailable',code:'AUDIO_PROVIDER_UNAVAILABLE',taskId,kind:admitted.kind};
  const {found,claim}=admitted;
  let publishing=false,code='AUDIO_MASTER_READ_FAILED';
  try{
   cancelled(signal);
   let r,targetDurationSeconds,actualDurationSeconds;
   let resultRef=audioResultRef(claim.projectId,claim.officialRequestId,found.effect);
   if(found.tts){
    const voice=found.tts===ttsVoiceType;
    resultRef=ttsRef(officialRequestId);
    code='AUDIO_TTS_SOURCE_INVALID';
    let args,performanceScript,cue;
    if(voice){
     const source=await pds.readTtsVoice(claim,{signal});
     check(exact(source,['title','voiceDirection','referenceText'])&&source.title===found.payload.label&&
      source.voiceDirection===found.payload.voiceDirection&&sourceText(source.referenceText,1100),code);
     const performance={voiceDirection:source.voiceDirection,referenceText:source.referenceText};
     code='AUDIO_TTS_CODEX_FAILED';cancelled(signal);
     const cues=await composeTts(Object.freeze(performance),{signal});
     code='AUDIO_TTS_CUES_INVALID';cancelled(signal);
     performanceScript=renderTtsPerformance(cues);
     args={language:'ko',text:performanceScript.spokenText,
       instruct:'Fictional Korean game character. '+cues[0].cue+' '+found.payload.voiceDirection};
     code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    }
    else{
     const source=await pds.readTts(claim,{signal,guide:guidedDialogue});
     const direct=found.payload.mode==='direct';
     check(exact(source,['text','direction','referenceText','referenceWav','context',...(guidedDialogue?['guide']:[])])&&sourceText(source.text,3200)&&sourceText(source.referenceText,3200)&&
      (direct?source.text===found.payload.text&&source.direction===found.payload.direction:
       sourceText(source.direction,12000)&&createHash('sha256').update(source.text).digest('hex')===found.payload.lineTextSha256),code);
     if(guidedDialogue)check(exact(source.guide,['markdown','sha256'])&&sourceText(source.guide.markdown,12000)&&shaPattern.test(source.guide.sha256),code);
     const ref=validateWavWithDuration(source.referenceWav,'tts',null);
     check(ref.artifact.sha256===found.payload.voice.sha256,code);
     const {context}=source,{actorId,npcId,story:storyPin,voice:voicePin,lineId}=found.payload;
     const story=context?.story,voiceContext=context?.voice,script=story?.script;
     const selected=Array.isArray(script?.beats)?script.beats.filter(b=>b?.id===lineId):[];
     const performanceRequest=found.payload.performanceRequest;
     check(exact(context,['selectedBeatId','story','voice',...(performanceRequest===undefined?[]:['performanceRequest'])])&&
      context.performanceRequest===performanceRequest&&
      (direct?context.selectedBeatId===null&&story===null:
       context.selectedBeatId===lineId&&exact(story,['id','sha256','title','intent','script'])&&story.id===storyPin.id&&story.sha256===storyPin.sha256&&
       typeof story.title==='string'&&typeof story.intent==='string'&&exact(script,['roles','beats'])&&
       Array.isArray(script.roles)&&selected.length===1&&selected[0].kind==='dialogue'&&selected[0].text===source.text&&selected[0].direction===source.direction)&&
      exact(voiceContext,['id','sha256','actorId','npcId','actorName','characterNotes'])&&
      voiceContext.id===voicePin.id&&voiceContext.sha256===voicePin.sha256&&voiceContext.actorId===actorId&&voiceContext.npcId===npcId&&
      typeof voiceContext.actorName==='string'&&typeof voiceContext.characterNotes==='string',code);
     code='AUDIO_TTS_CODEX_FAILED';cancelled(signal);
     const exactCue=direct&&source.direction.startsWith(exactTtsCuePrefix)?source.direction.slice(exactTtsCuePrefix.length):null;
     check(exactCue===null||guidedDialogue,'AUDIO_TTS_EXACT_CUES_UNAVAILABLE');
     cue=exactCue??await composeDialogue(Object.freeze({text:source.text,direction:source.direction,selectedBeatId:lineId??null,
      story:direct?null:{title:story.title,intent:story.intent,script},
      ...(performanceRequest===undefined?{}:{performanceRequest}),...(guidedDialogue?{actingGuide:source.guide}:{}),voice:{id:voiceContext.id,actorName:voiceContext.actorName,
       characterNotes:voiceContext.characterNotes,referenceText:source.referenceText}}),{signal});
     code='AUDIO_TTS_CUES_INVALID';cancelled(signal);
     const taggedText=guidedDialogue?validateTaggedDialogue(source.text,cue):renderTtsDialogue(source.text,cue);
     if(guidedDialogue)cue={performanceText:taggedText,guideSha256:source.guide.sha256};
     args={language:'ko',taggedText,referenceText:source.referenceText,referenceWav:source.referenceWav};
     code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    }
    code='AUDIO_TTS_RENDER_FAILED';cancelled(signal);
    const outcome=await adapters[voice?'ttsVoice':'ttsDialogue'](Object.freeze(args),{signal});
    code='AUDIO_TTS_WAV_INVALID';cancelled(signal);
    check(exact(outcome,['wav']),code);
    const rendered=validateWavWithDuration(outcome.wav,'tts',null);
    code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    publishing=true;r=voice?await pds.publishTts(claim,rendered.artifact,performanceScript):
     await pds.publishTtsDialogue(claim,rendered.artifact,cue);
   }else if(found.effect){
    code='AUDIO_RENDER_FAILED';
    const {prompt,durationSeconds}=found.payload;
    const outcome=await adapters.effect(Object.freeze({prompt,durationSeconds}),{signal});
    code='AUDIO_EFFECT_WAV_INVALID';cancelled(signal);
    check(exact(outcome,['wav']),code);
    const rendered=validateWavWithDuration(outcome.wav,'effect',durationSeconds);
    code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    if(found.stage){
     check(typeof pds.stageEffect==='function','AUDIO_EFFECT_STAGE_PORT_REQUIRED');
     resultRef='workflow-stage/audio-effect/'+officialRequestId+'/'+rendered.artifact.sha256+'.wav';
     publishing=true;r=await pds.stageEffect(claim,rendered.artifact);
    }else{publishing=true;r=await pds.publishEffect(claim,rendered.artifact);}
   }else if(found.separate){
    code='AUDIO_SEPARATION_SOURCE_INVALID';
    const source=await pds.readSeparate(claim,{signal});
    check(exact(source,['sourceOfficialRequestId','sourceSha256','bytes','mimeType','wav'])&&
     source.sourceOfficialRequestId===found.payload.sourceOfficialRequestId&&source.sourceSha256===found.payload.sourceSha256&&
     source.mimeType==='audio/wav'&&Buffer.isBuffer(source.wav)&&source.wav.length===source.bytes,code);
    const original=validateWavWithDuration(source.wav,audioKind,null);
    check(original.artifact.sha256===source.sourceSha256,code);
    code='AUDIO_RENDER_FAILED';cancelled(signal);
    const separated=await adapters.separate(Object.freeze({sourceSha256:source.sourceSha256,sourceWav:source.wav}),{signal});
    code='AUDIO_SEPARATION_WAV_INVALID';cancelled(signal);
    const rendered=validateWavWithDuration(separated.wav,audioKind,null);
    check(rendered.artifact.sha256!==source.sourceSha256&&Math.abs(rendered.duration-original.duration)<=.100000001,code);
    actualDurationSeconds=rendered.duration;
    code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    publishing=true;
    r=await pds.publishSeparate(claim,rendered.artifact);
   }else{
    const source=await pds.read(claim,{signal});
    const basis=captionInput(found.payload,source);
    const {kind,title,durationSeconds,text,lyricsRequest}=found.payload;
    targetDurationSeconds=found.payload.targetDurationSeconds;
    let lyrics=text;
    if(lyricsRequest!==undefined){
     code='AUDIO_LYRIC_FAILED';cancelled(signal);
     check(typeof composeLyrics==='function','AUDIO_LYRIC_UNAVAILABLE');
     lyrics=validateGeneratedLyrics(await composeLyrics({...basis,lyricsRequest},{signal}));
    }
    code='AUDIO_CAPTION_FAILED';cancelled(signal);
    const prompt=validateCaption(await composeCaption(basis,{signal}));
    const input=Object.freeze({kind,title,prompt,durationSeconds,...(lyrics?{text:lyrics}:{}),...(targetDurationSeconds===undefined?{}:{targetDurationSeconds})});
    code='AUDIO_RENDER_FAILED';cancelled(signal);
    const outcome=await adapters.bgm(input,{signal});
    code='AUDIO_MODEL_METADATA_INVALID';cancelled(signal);
    check(exact(outcome,['wav','bpm','bpmBasis'])&&((outcome.bpm===null&&outcome.bpmBasis==='unavailable')||
     (Number.isSafeInteger(outcome.bpm)&&outcome.bpm>=30&&outcome.bpm<=300&&outcome.bpmBasis==='model')),code);
    code='AUDIO_WAV_INVALID';
    const verified=validateWavWithDuration(outcome.wav,input.kind,found.payload.durationSeconds);
    if(targetDurationSeconds!==undefined&&verified.duration<targetDurationSeconds){
     code='AUDIO_FULL_DURATION_NOT_MET';
     throw Error(code);
    }
    const artifact=Object.freeze({...verified.artifact,bpm:outcome.bpm});
    const sourceBinding=Object.freeze({conceptId:source.conceptId,sectionSha256:source.sectionSha256});
    code='AUDIO_CLAIM_CHANGED';sameClaim(db,claim,found);
    publishing=true;
    actualDurationSeconds=verified.duration;
    r=await pds.publish(claim,sourceBinding,artifact); // no interrupt after sending
   }
   const scopedBgmRef=(found.effect||found.tts)?null:resultRef.replace('/audio/','/audio/bgm/');
   check(exact(r,['ok','resultRef'])&&r.ok===true&&(r.resultRef===resultRef||r.resultRef===scopedBgmRef),'AUDIO_PUBLICATION_UNVERIFIED');
   return {state:'handed_off',taskId,resultRef:r.resultRef,...(targetDurationSeconds===undefined?{}:{
    targetDurationSeconds,actualDurationSeconds,targetReached:actualDurationSeconds>=targetDurationSeconds})};
  }catch(e){
   if(!publishing||e instanceof AudioDefinitelyRejected){
    try{tx(db,()=>{
     sameClaim(db,claim,found);
     check(markWorkflowTaskFailed(db,{...claim,workerType:WORKER}),'AUDIO_FAILURE_CLAIM_CHANGED');
    });const failure={state:'failed',taskId,code:publishing?'AUDIO_PUBLICATION_DEFINITELY_REJECTED':signal?.aborted?'AUDIO_CANCELLED':code};
     if(failure.code==='AUDIO_LYRIC_FAILED'){
      failure.providerPhase='lyrics';
      failure.providerCode=typeof e?.message==='string'&&/^AUDIO_LYRIC_[A-Z_]{2,40}$/u.test(e.message)?e.message:'AUDIO_LYRIC_UNCLASSIFIED';
     }
     if(failure.code==='AUDIO_CAPTION_FAILED'){
      failure.providerPhase='caption';
      failure.providerCode=typeof e?.message==='string'&&/^AUDIO_CAPTION_[A-Z_]{2,40}$/u.test(e.message)?e.message:'AUDIO_CAPTION_UNCLASSIFIED';
     }
     if(failure.code==='AUDIO_TTS_CODEX_FAILED'){
      failure.providerPhase='plan';
      failure.providerCode=typeof e?.message==='string'&&/^AUDIO_TTS_CODEX_[A-Z_]{2,52}$/u.test(e.message)?e.message:'AUDIO_TTS_CODEX_UNCLASSIFIED';
     }
     if(failure.code==='AUDIO_TTS_RENDER_FAILED'){
      failure.providerPhase='render';
      failure.providerCode=['AUDIO_TTS_MEMORY_EXHAUSTED','AUDIO_TTS_PROCESS_KILLED','AUDIO_TTS_OUTPUT_LIMIT','AUDIO_TTS_PROVIDER_UNAVAILABLE'].includes(e?.message)
       ?e.message:'AUDIO_TTS_PROVIDER_FAILED';
     }
     if(failure.code==='AUDIO_RENDER_FAILED'&&['setup','plan','render','verify','unknown'].includes(e?.providerPhase)&&
        typeof e.providerCode==='string'&&/^(?:AUDIO_HQ_|HQ_)[A-Z0-9_]{1,52}$/.test(e.providerCode)){
      failure.providerPhase=e.providerPhase;failure.providerCode=e.providerCode;
     }
     return failure;}catch{}
   }
   return {state:'requires_reconciliation',taskId,code:publishing?'AUDIO_PUBLICATION_UNCERTAIN':'AUDIO_CLAIM_CHANGED'};
  }
 }finally{db.close();}
}
