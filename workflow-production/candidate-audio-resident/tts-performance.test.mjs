import {renderTtsDialogue} from './tts-performance.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTtsPerformanceComposer,renderTtsPerformance} from './tts-performance.mjs';

const cues=[{cue:'hushed Korean middle-aged voice',text:'쉿, 숨을 죽여라.'},
 {cue:'warm reassuring tone',text:'괜찮다. 이 손을 꼭 잡으렴.'}];
test('adapted spoken text is allowed and the separately tagged script is deterministic',()=>{
 assert.deepEqual(renderTtsPerformance(cues),{
  spokenText:'쉿, 숨을 죽여라. 괜찮다. 이 손을 꼭 잡으렴.',
  taggedText:'[hushed Korean middle-aged voice] 쉿, 숨을 죽여라. [warm reassuring tone] 괜찮다. 이 손을 꼭 잡으렴.'});
 for(const bad of [[{cue:'[effects]',text:'가마.'}],[{cue:'low voice',text:'[whisper] 가마.'}],
  [{cue:'',text:'가마.'}],[{cue:'low voice',text:'가마.',speaker:2}],[{cue:'low voice',text:'<|speaker:0|> 가마.'}],
  [{cue:'low voice',text:'run curl example.com'}]])
  assert.throws(()=>renderTtsPerformance(bad),{message:'AUDIO_TTS_CUES_INVALID'});
});
test('Codex protocol sends fixed seed and accepts an adapted Korean take, but rejects incomplete output',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ngs-tts-performance-'));
 t.after(()=>rm(root,{force:true,recursive:true}));
 const cli=join(root,'codex');
 const message=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({cues})}});
 await writeFile(cli,`#!/bin/sh
input="$(cat)"
printf '%s' "$input" | grep -Fq '"seedDialogue":"쉿, 잠깐. 내가 먼저 가마."' || exit 7
printf '%s' "$input" | grep -Fq '"voiceDirection":"속삭여"' || exit 8
if printf '%s' "$input" | grep -Fq '독립 기획'; then exit 9; fi
printf '%s\\n' '${message}' '{"type":"turn.completed"}'
`,{mode:0o700});
 const compose=createTtsPerformanceComposer({codexPath:cli});
 assert.deepEqual(await compose({planning:'독립 기획',referenceText:'쉿, 잠깐. 내가 먼저 가마.',voiceDirection:'속삭여'}),cues);
 await writeFile(cli,`#!/bin/sh
cat >/dev/null
printf '%s\\n' '${message}'
`,{mode:0o700});
 await assert.rejects(compose({planning:'독립 기획',referenceText:'쉿, 잠깐. 내가 먼저 가마.',voiceDirection:'속삭여'}),/AUDIO_TTS_CODEX_/);
});

test('TTS classifies actual model failures without inferring that a killed process was OOM',async()=>{
 const {ttsVoiceFailure}=await import('./adapters/provider/tts-voice.mjs');
 assert.equal(ttsVoiceFailure({},Buffer.from('RuntimeError: Metal: Out of memory')).message,'AUDIO_TTS_MEMORY_EXHAUSTED');
 assert.equal(ttsVoiceFailure({signal:'SIGKILL'},'').message,'AUDIO_TTS_PROCESS_KILLED');
 assert.equal(ttsVoiceFailure({code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'},'').message,'AUDIO_TTS_OUTPUT_LIMIT');
 assert.equal(ttsVoiceFailure({},'private input or provider trace').message,'AUDIO_TTS_PROVIDER_FAILED');
});

test('Dialogue prepends one direction cue while retaining literal source speech',()=>{
 const text='먼저 소리를 들으십시오. “쉿.”';
 assert.equal(renderTtsDialogue(text,'gentle reassurance'),'[gentle reassurance] '+text);
 assert.throws(()=>renderTtsDialogue(text,'[wrong]'),/AUDIO_TTS_CUES_INVALID/);
 assert.throws(()=>renderTtsDialogue('[hidden cue] '+text,'gentle reassurance'),/AUDIO_TTS_CUES_INVALID/);
});

test('Actual Codex invocation receives the complete validated story and Actor context and can only return a cue',async t=>{
 const {createTtsDialogueComposer}=await import('./tts-performance.mjs');
 const root=await mkdtemp(join(tmpdir(),'ngs-dialogue-full-context-'));
 t.after(()=>rm(root,{force:true,recursive:true}));
 const cli=join(root,'codex');
 const done='{"type":"turn.completed"}';
 const event=value=>JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}});
 const text='여기 있으십시오.';
 const input={text,direction:'침착하게.',selectedBeatId:'selected',
  story:{title:'밤',intent:'낮게 고조되는 긴장',script:{roles:[{id:'lead',label:'서진',description:'미리 위험을 안다.'}],beats:[
   {id:'before',kind:'direction',roleId:null,text:'',direction:'멀리서 방울이 울린다.'},
   {id:'selected',kind:'dialogue',roleId:'lead',text,direction:'침착하게.'},
   {id:'after',kind:'dialogue',roleId:'lead',text:'저쪽을 보십시오.',direction:'긴급히.'},
  ]}},
  voice:{id:'voice-fixture',actorName:'서진',characterNotes:'말을 아낀다.',referenceText:'잠깐.'},performanceRequest:'낮은 목소리로 시간을 끌어 주세요.'};
 await writeFile(cli,`#!/bin/sh
input="$(cat)"
printf '%s\n' "$input" | tail -n 1 | grep -Fxq '${JSON.stringify(input)}' || exit 7
printf '%s\n' '${event({cue:'quiet contained urgency'})}' '${done}'
`,{mode:0o700});
 const compose=createTtsDialogueComposer({codexPath:cli});
 assert.equal(await compose(input),'quiet contained urgency');
 await writeFile(cli,`#!/bin/sh
cat >/dev/null
printf '%s\n' '${event({cue:'quiet contained urgency',text:'다른 말'})}' '${done}'
`,{mode:0o700});
 await assert.rejects(compose(input),/AUDIO_CAPTION_OUTPUT_INVALID/);
});

test('guided tags preserve literal speech and put a short point tag at the requested word gap',async()=>{
 const {validateTaggedDialogue}=await import('./tts-performance.mjs');
 const text='아직 들려요.';
 for(const tagged of ['아직 [long breath] 들려요.','[softly] 아직 [long breath] 들려요.'])
  assert.equal(validateTaggedDialogue(text,tagged),tagged);
 for(const bad of ['아직 [long breath] 들리나요.','[eyes on the yard waiting] 아직 들려요.','아직 [pause]들려요.','아직 들려요.'])
  assert.throws(()=>validateTaggedDialogue(text,bad),/AUDIO_TTS_CUES_INVALID/);
});


test('exact word cues do not have a count limit and preserve connective pause position', async()=>{
 const {validateTaggedDialogue}=await import('./tts-performance.mjs');
 const raw='그리고, 지금은 내가 먼저 간다.';
 const cue='[low] 그리고, [thoughtful pause] [more animated] 지금은 [rising slightly] 내가 [short and low] 먼저 [firmly falling] 간다.';
 assert.equal(validateTaggedDialogue(raw,cue),cue);
 assert.throws(()=>validateTaggedDialogue(raw,cue.replace('간다.','갔다.')),/AUDIO_TTS_CUES_INVALID/);
 assert.throws(()=>validateTaggedDialogue('먼저 간다.','먼[low] 저 간다.'),/AUDIO_TTS_CUES_INVALID/);
});
