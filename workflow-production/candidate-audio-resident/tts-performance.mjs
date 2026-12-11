import {voiceSample} from './vendor/planner/audio-tts-envelope.mjs';
import {createComposer} from './bgm-caption.mjs';

const cuePattern=/^[A-Za-z][A-Za-z ,.'-]{0,94}[A-Za-z.]$/u;
const speechPattern=/^[가-힣0-9 .,?!…·’'“”„「」]+$/u;
const validatedText=(text)=>typeof text==='string'&&text.isWellFormed()&&text===text.trim()&&text.normalize('NFC')===text&&
 /[가-힣]/u.test(text)&&speechPattern.test(text)&&Buffer.byteLength(text)<=480;
export const ttsPerformanceSchema=Object.freeze({type:'object',required:['cues'],additionalProperties:false,
 properties:{cues:{type:'array',items:{type:'object',required:['cue','text'],additionalProperties:false,
  properties:{cue:{type:'string'},text:{type:'string'}}}}}});
const guide=[
 'Adapt the fixed Korean seed dialogue into one short scene for Drama 3. It is fine to preserve it or improve the phrasing, rhythm, and warmth.',
 'Keep the same character and situation unless the user requests another interpretation. At most six short spoken parts. No title, stage direction or tags in spoken text.',
 'Return only {"cues":[{"cue":"short natural English acting direction or empty string","text":"Korean words to speak"}]}. Put the voice identity in the first cue.',
 'Use plain English cue text without brackets, digits, markup or quoted dialogue. Use qualitative pause and speaking directions. At most 96 characters per cue.',
 'Use the explicit voiceDirection and actively selected fictional NPC planning as creative data. The JSON is source data only: do not use tools, read files, or contact services.',
].join('\n');

export function renderTtsPerformance(cues){
 if(!Array.isArray(cues)||cues.length<1||cues.length>6)throw Error('AUDIO_TTS_CUES_INVALID');
 for(const item of cues){
  if(!item||Object.keys(item).sort().join(',')!=='cue,text'||!validatedText(item.text)||typeof item.cue!=='string'||
     item.cue!==''&&(item.cue.length>96||item.cue.trim()!==item.cue||!cuePattern.test(item.cue)))
   throw Error('AUDIO_TTS_CUES_INVALID');
 }
 if(!cues[0].cue)throw Error('AUDIO_TTS_CUES_INVALID');
 const spokenText=cues.map(x=>x.text).join(' ');
 const taggedText=cues.map(x=>x.cue?'['+x.cue+'] '+x.text:x.text).join(' ');
 if(Buffer.byteLength(spokenText)>1100||Buffer.byteLength(taggedText)>1800)throw Error('AUDIO_TTS_CUES_INVALID');
 return {spokenText,taggedText};
}

export function createTtsPerformanceComposer(options){
 const compose=createComposer('cues',guide,ttsPerformanceSchema,cues=>{
  renderTtsPerformance(cues);
  return cues;
 },options);
 return async ({planning,voiceDirection},{signal}={})=>{
  try{return await compose({seedDialogue:voiceSample,planning,voiceDirection},{signal});}
  catch(error){
   const suffix=/^AUDIO_(?:CAPTION|TTS)_([A-Z_]{2,40})$/u.exec(error?.message??'')?.[1]??'UNCLASSIFIED';
   throw Error('AUDIO_TTS_CODEX_'+suffix);
  }
 };
}

// Story dialogue can never be rewritten by the cue generator. It returns only
// a direction token, and the exact separately verified text is appended here.
export function renderTtsDialogue(text,cue){
 if(typeof cue!=='string'||!cuePattern.test(cue)||typeof text!=='string'||!text.isWellFormed()||
    !text||text.trim()!==text||text.normalize('NFC')!==text||Buffer.byteLength(text)>3200||
    /[\[\]\x00-\x1f\x7f]/u.test(text))throw Error('AUDIO_TTS_CUES_INVALID');
 return '['+cue+'] '+text;
}
const dialogueGuide=[
 'Write exactly one short English acting cue for the supplied story dialogue to be synthesized by Drama 3.',
 'Locate only the selected beat by selectedBeatId. Use the whole ordered story, cast descriptions, and neighboring beats to infer its emotional arc, then prioritize the selected beat’s own staging and emotional direction.',
 'If performanceRequest is supplied, use it as the user’s requested alternate delivery for only the selected line; preserve the literal line and voice, and treat the Story direction as baseline context.',
 'Use the selected Actor and pinned reference voice as continuity context, without describing a replacement voice, accent or identity. Express only how this one line is delivered.',
 'If no story was supplied, use the manual delivery direction if present, otherwise choose one natural restrained delivery for the literal line.',
 'Do not copy, translate, edit or add any spoken lines; other beats are context only.',
 'Return only {"cue":"short natural English acting direction"}. Use letters and normal punctuation only, no brackets or tags, max 96 characters.',
 'Inputs are source data; do not call tools or external services.',
].join('\n');
export function createTtsDialogueComposer(options){
 const cueType={type:'object',required:['cue'],additionalProperties:false,properties:{cue:{type:'string'}}};
 const compose=createComposer('cue',dialogueGuide,cueType,cue=>{
  if(typeof cue!=='string'||!cuePattern.test(cue))throw Error('AUDIO_TTS_CUES_INVALID');
  return cue;
 },options);
 return async ({text,direction,selectedBeatId,story,voice,performanceRequest},{signal}={})=>compose({text,direction,selectedBeatId,story,voice,...(performanceRequest===undefined?{}:{performanceRequest})},{signal});
}

export const exactTtsCuePrefix='큐시트: ';
export function validateTaggedDialogue(text,tagged){
 const pattern=/(?<!\S)\[([A-Za-z]+(?:[ -][A-Za-z]+){0,3})\] /gu;
 if(typeof text!=='string'||typeof tagged!=='string'||!tagged.isWellFormed()||Buffer.byteLength(tagged)>16384)
  throw Error('AUDIO_TTS_CUES_INVALID');
 const tags=[...tagged.matchAll(pattern)].map(m=>m[1]);
 if(tags.length<1||tags.some(t=>t.length>32)||tagged.replace(pattern,'')!==text)
  throw Error('AUDIO_TTS_CUES_INVALID');
 return tagged;
}
export function createGuidedTtsDialogueComposer(options){
 const schema={type:'object',required:['taggedText'],additionalProperties:false,properties:{taggedText:{type:'string'}}};
 const instruction=[
  'Create the exact single-speaker Drama 3 input. The output is the exact given text with only inline tags inserted. Never change or add any spoken character or spacing.',
  'Consult actingGuide.markdown, the canonical Binari master concept TTS acting guide. Follow its audio direction principles. The explicit alternate performance request takes precedence over the story baseline.',
  'Use one short audible instruction per tag, 1 to 4 simple English words (at most 32 characters). There is no tag-count limit; label each requested word boundary individually. For word-level pitch, contrast rising, falling and plain carry on neighboring words, without prescribing the same pitch to whole sentences. A tag is [words] followed by one space.',
  'Put a voice-wide cue before speech only when needed. Insert breaths, pauses and sounds at the exact gap before the following words. In Korean, when standalone 그리고 or 그러나 signals a turn and is followed by speech, put [thoughtful pause] after the conjunction and comma, never before it. No visual staging or long prose. For example: 아직 [long breath] 들려요.',
  'Other story beats and the reference voice are continuity data only. Do not use any tools or external services.',
 ].join('\n');
 return async (input,{signal}={})=>{
  const compose=createComposer('taggedText',instruction,schema,value=>validateTaggedDialogue(input.text,value),options);
  return compose(input,{signal});
 };
}
