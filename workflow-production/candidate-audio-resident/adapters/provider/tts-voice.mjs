import {execFile} from 'node:child_process';
import {accessSync,constants,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const runner=fileURLToPath(new URL('./tts-voice.py',import.meta.url));
const revision='2b0c8028998533972e77359cce56b8bf1c5d6d4a';
const weights={'codec.safetensors':1572080341,'model-00001.safetensors':4324625361,'model-00002.safetensors':4390422858,
 'model-00003.safetensors':4304379873,'model-00004.safetensors':4426404468,'model-00005.safetensors':4302695649,'model-00006.safetensors':439426211};
const runtime=join(homedir(),'Workspaces/Workers/runtime/drama3-tts-voice-design');
export function availableTtsVoiceRuntime(){
 if(process.platform!=='darwin'||process.arch!=='arm64')return null;
 try{
  const st=lstatSync(runtime),model=join(runtime,'model');
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(runtime)!==runtime||
     realpathSync(model)!==model||!lstatSync(join(model,'config.json')).isFile())return null;
  // This marker is installed only by an operator after verifying the offline model snapshot.
  const marker=lstatSync(join(runtime,'verified.offline'));
  if(!marker.isFile()||marker.uid!==process.getuid()||(marker.mode&0o022)!==0)return null;
  if(readFileSync(join(runtime,'verified.offline'),'utf8').trim()!==revision)return null;
  for(const [name,size] of Object.entries(weights)){
   const file=join(model,name),entry=lstatSync(file);
   if(realpathSync(file)!==file||!entry.isFile()||entry.uid!==process.getuid()||entry.size!==size||(entry.mode&0o022)!==0)return null;
  }
  accessSync(join(runtime,'.venv/bin/python'),constants.X_OK);
  return runtime;
 }catch{return null;}
}

export function ttsVoiceFailure(error,stderr){
 const detail=Buffer.isBuffer(stderr)?stderr.toString('utf8'):String(stderr??'');
 const code=/out of memory|insufficient (?:available |device |gpu )?memory|MTLCommandBufferErrorOutOfMemory|kIOGPUCommandBufferCallbackErrorOutOfMemory/iu.test(detail)
  ?'AUDIO_TTS_MEMORY_EXHAUSTED':error?.signal==='SIGKILL'?'AUDIO_TTS_PROCESS_KILLED':
   error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'AUDIO_TTS_OUTPUT_LIMIT':'AUDIO_TTS_PROVIDER_FAILED';
 return Error(code);
}
function adapter(dialogue){
 return (input,{signal}={})=>new Promise((resolve,reject)=>{
  if(!availableTtsVoiceRuntime()){reject(Error('AUDIO_TTS_PROVIDER_UNAVAILABLE'));return;}
  const body=Buffer.from(JSON.stringify(dialogue?{language:input.language,taggedText:input.taggedText,referenceText:input.referenceText,referenceBase64:input.referenceWav.toString('base64')}:input));
  if(body.length>(dialogue?5690000:16384)){reject(Error('AUDIO_TTS_INPUT_INVALID'));return;}
  const child=execFile(join(runtime,'.venv/bin/python'),['-I','-B',runner,runtime],{
   signal,cwd:runtime,timeout:180000,maxBuffer:4*1024*1024,encoding:'buffer',
   env:{HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'},
  },(error,wav,stderr)=>error?reject(ttsVoiceFailure(error,stderr)):resolve({wav}));
  child.stdin?.on('error',()=>{});
  child.stdin?.end(body);
 });
}

export const createTtsVoiceAdapter=()=>adapter(false);
export const createTtsDialogueAdapter=()=>adapter(true);
