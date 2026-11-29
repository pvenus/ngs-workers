/** Local Stable Audio 3 Small SFX, independent of the resident BGM process. */
import {spawn} from 'node:child_process';
import {accessSync,constants,lstatSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const runner=fileURLToPath(new URL('./sound-effect.py',import.meta.url));
const snapshot='da6edc54ddba10bfd79a077102ded687f80e882b';
const checkpointAssets=Object.freeze({
 'dit_sm-sfx_f16.npz':[919193814,'7e702d2640699a57fe436ca975fda16832040ba568c1e092c2ae826987558118'],
 'same_s_decoder_f32.npz':[218090820,'909928a8e6937c1ebe6ac4b729f0462bd3773704a11ea18278e42671dc69bfe4'],
 't5gemma_f16.npz':[567443068,'8deb20489f36d9aec539f26c9c67321f99bc5fe300d470435ed6e76be4f16bbd'],
});
export const effectRuntimePath=join(homedir(),'Workspaces/Workers/runtime/stable-audio-3-sfx-20261111');
const maxWavBytes=44+8*44100*4;
function check(value){if(!value)throw Error('AUDIO_EFFECT_PROVIDER_UNAVAILABLE');}
export function availableEffectRuntime(){
 if(process.platform!=='darwin'||process.arch!=='arm64')return null;
 try{
  const root=effectRuntimePath,st=lstatSync(root);
  check(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o077)===0&&realpathSync(root)===root);
  check(lstatSync(join(root,'scripts/sa3_mlx.py')).isFile());
  accessSync(join(root,'.venv/bin/python'),constants.X_OK);
  const modelRoot=join(homedir(),'.cache/huggingface/hub/models--stabilityai--stable-audio-3-optimized');
  for(const [name,[size,sha]] of Object.entries(checkpointAssets)){
   const file=join(root,'models/mlx',name);
   const verified=realpathSync(join(modelRoot,'snapshots',snapshot,'MLX',name));
   const entry=statSync(verified);
   check(realpathSync(file)===verified&&verified===join(modelRoot,'blobs',sha)&&basename(verified)===sha&&
    entry.isFile()&&entry.uid===process.getuid()&&entry.size===size&&(entry.mode&0o022)===0);
  }
  return root;
 }catch{return null;}
}
const guardedEnvironment=()=>({
 HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',
 HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',TOKENIZERS_PARALLELISM:'false',
});

export function createSoundEffectAdapter(runtime,{spawnProcess=spawn}={}){
 check(runtime===effectRuntimePath);
 return (value,{signal}={})=>new Promise((resolve,reject)=>{
  const fail=code=>reject(Error(code));
  if(!value||Object.keys(value).sort().join(',')!=='durationSeconds,prompt'||typeof value.prompt!=='string'||
     !value.prompt.trim()||!value.prompt.isWellFormed()||[...value.prompt].length>2000||
     !Number.isFinite(value.durationSeconds)||value.durationSeconds<.25||value.durationSeconds>8){
   fail('AUDIO_EFFECT_INPUT_INVALID');return;
  }
  if(signal?.aborted){fail('AUDIO_EFFECT_CANCELLED');return;}
  if(availableEffectRuntime()!==runtime){fail('AUDIO_EFFECT_PROVIDER_UNAVAILABLE');return;}
  const child=spawnProcess(join(runtime,'.venv/bin/python'),['-I','-B',runner,runtime],{
   env:guardedEnvironment(),cwd:runtime,stdio:['pipe','pipe','ignore'],
  });
  let total=0,reason,killTimer;const chunks=[];
  const abort=()=>stop('AUDIO_EFFECT_CANCELLED');
  const timeout=setTimeout(()=>stop('AUDIO_EFFECT_PROVIDER_TIMEOUT'),120_000);
  function stop(code){
   if(reason)return;
   reason=code;child.kill('SIGTERM');killTimer=setTimeout(()=>child.kill('SIGKILL'),3_000);killTimer.unref();
  }
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  child.stdin.on('error',()=>stop('AUDIO_EFFECT_PROVIDER_FAILED'));
  child.on('error',()=>stop('AUDIO_EFFECT_PROVIDER_UNAVAILABLE'));
  child.stdout.on('data',chunk=>{
   if(reason)return;
   total+=chunk.length;if(total>maxWavBytes){stop('AUDIO_EFFECT_OUTPUT_OVERSIZE');return;}
   chunks.push(chunk);
  });
  child.once('close',code=>{
   signal?.removeEventListener('abort',abort);clearTimeout(timeout);clearTimeout(killTimer);
   if(reason||code!==0||total<44){fail(reason??'AUDIO_EFFECT_PROVIDER_FAILED');return;}
   resolve({wav:Buffer.concat(chunks,total)});
  });
  child.stdin.end(JSON.stringify(value));
 });
}
