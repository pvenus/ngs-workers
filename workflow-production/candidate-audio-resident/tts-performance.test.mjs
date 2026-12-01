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
printf '%s' "$input" | grep -q '"seedDialogue":"쉿, 잠깐.' || exit 7
printf '%s\\n' '${message}' '{"type":"turn.completed"}'
`,{mode:0o700});
 const compose=createTtsPerformanceComposer({codexPath:cli});
 assert.deepEqual(await compose({planning:'독립 기획',voiceDirection:'속삭여'}),cues);
 await writeFile(cli,`#!/bin/sh
cat >/dev/null
printf '%s\\n' '${message}'
`,{mode:0o700});
 await assert.rejects(compose({planning:'독립 기획',voiceDirection:'속삭여'}),/AUDIO_TTS_CODEX_/);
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
