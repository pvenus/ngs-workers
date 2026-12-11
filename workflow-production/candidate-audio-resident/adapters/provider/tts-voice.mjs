import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const runner=fileURLToPath(new URL('./tts-voice.py',import.meta.url));
const revision='2b0c8028998533972e77359cce56b8bf1c5d6d4a';
const weights={'codec.safetensors':1572080341,'model-00001.safetensors':4324625361,'model-00002.safetensors':4390422858,
 'model-00003.safetensors':4304379873,'model-00004.safetensors':4426404468,'model-00005.safetensors':4302695649,'model-00006.safetensors':439426211};
const runtime=join(homedir(),'Workspaces/Workers/runtime/drama3-tts-voice-design');
const qwenRuntime=join(homedir(),'Workspaces/Workers/runtime/qwen3-tts-voice-design');
const qwenConfigSha='b91c47798e77e259e6b86987e48d7a5eca8e703205e00afb63fe08ec5251f983';
const voxRuntime=join(homedir(),'Workspaces/Workers/runtime/voxcpm2-voice-design');
const voxRevision='a7fb80d9056983135a54ca3f71fcc5a637ccddf5';
const voxConfigSha='cf9f7d2b880e63720b6d886319b0d6ab14182bcf2939915fdf3aad12d60bc071';
const voxFiles={'config.json':5210,'model-00001.safetensors':4286190791,'model-00002.safetensors':669068875,
 'model.safetensors.index.json':67424,'special_tokens_map.json':1632,'tokenizer.json':3676772,'tokenizer_config.json':4952};

export function availableVoxTtsVoiceRuntime(root=voxRuntime){
 if(process.platform!=='darwin'||process.arch!=='arm64')return null;
 try{
  const st=lstatSync(root),model=join(root,'model'),marker=join(root,'verified.offline');
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(root)!==root||
     realpathSync(model)!==model)return null;
  const safe=(f,size)=>{const e=lstatSync(f);return e.isFile()&&e.uid===process.getuid()&&
   (e.mode&0o022)===0&&realpathSync(f)===f&&e.size===size;};
  if(!safe(marker,voxRevision.length+1)||readFileSync(marker,'utf8')!==voxRevision+'\n')return null;
  for(const [name,size] of Object.entries(voxFiles))if(!safe(join(model,name),size))return null;
  if(createHash('sha256').update(readFileSync(join(model,'config.json'))).digest('hex')!==voxConfigSha)return null;
  accessSync(join(root,'.venv/bin/python'),constants.X_OK);
  return root;
 }catch{return null;}
}

const qwenWeights={'model.safetensors':2393308931,'speech_tokenizer/model.safetensors':682293092};

export function availableQwenTtsVoiceRuntime(root=qwenRuntime){
 if(process.platform!=='darwin'||process.arch!=='arm64')return null;
 try{
  const st=lstatSync(root),model=join(root,'model'),marker=join(root,'verified.offline'),config=join(model,'config.json');
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0||realpathSync(root)!==root||
     realpathSync(model)!==model)return null;
  const safe=f=>{const e=lstatSync(f);return e.isFile()&&e.uid===process.getuid()&&(e.mode&0o022)===0&&realpathSync(f)===f;};
  if(!safe(marker)||!safe(config)||lstatSync(marker).size!==65||lstatSync(config).size>32768||
     readFileSync(marker,'utf8')!==qwenConfigSha+'\n')return null;
  const raw=readFileSync(config),parsed=JSON.parse(raw.toString('utf8'));
  if(createHash('sha256').update(raw).digest('hex')!==qwenConfigSha||parsed.tts_model_type!=='voice_design'||
     parsed.tts_model_size!=='1b7'||parsed.quantization?.bits!==8)return null;
  for(const [name,size] of Object.entries(qwenWeights)){
   const f=join(model,name);if(!safe(f)||lstatSync(f).size!==size)return null;
  }
  accessSync(join(root,'.venv/bin/python'),constants.X_OK);
  return root;
 }catch{return null;}
}
export function availableTtsDialogueRuntime(){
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
function adapter(dialogue,qwenRoot,voxRoot){
 return (input,{signal}={})=>new Promise((resolve,reject)=>{
  const homeRuntime=dialogue?availableTtsDialogueRuntime():input.model==='qwen3-tts'?availableQwenTtsVoiceRuntime(qwenRoot):
   input.model==='voxcpm2'?availableVoxTtsVoiceRuntime(voxRoot):null;
  if(!homeRuntime){reject(Error('AUDIO_TTS_PROVIDER_UNAVAILABLE'));return;}
  const body=Buffer.from(JSON.stringify(dialogue?{language:input.language,taggedText:input.taggedText,referenceText:input.referenceText,referenceBase64:input.referenceWav.toString('base64')}:input));
  if(body.length>(dialogue?5690000:16384)){reject(Error('AUDIO_TTS_INPUT_INVALID'));return;}
  const child=execFile(join(homeRuntime,'.venv/bin/python'),['-I','-B',runner,homeRuntime],{
   signal,cwd:homeRuntime,timeout:180000,maxBuffer:4*1024*1024,encoding:'buffer',
   env:{HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1'},
  },(error,wav,stderr)=>error?reject(ttsVoiceFailure(error,stderr)):resolve({wav}));
  child.stdin?.on('error',()=>{});
  child.stdin?.end(body);
 });
}

export const createTtsVoiceAdapter=({root,voxRoot}={})=>adapter(false,root,voxRoot);
export const createTtsDialogueAdapter=()=>adapter(true);
