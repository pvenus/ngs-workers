import {createTtsPerformanceComposer,createGuidedTtsDialogueComposer} from './tts-performance.mjs';
import {availableTtsDialogueRuntime,availableQwenTtsVoiceRuntime,createTtsVoiceAdapter,createTtsDialogueAdapter} from './adapters/provider/tts-voice.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertDatabasePath} from './workflow-ready.mjs';
import {nextAudioFromPath,runAudioFromPath} from './audio-worker.mjs';
import {createCaptionComposer,createLyricsComposer} from './bgm-caption.mjs';
import {audioLifecycle} from './adapters/provider/audio-resident-bridge.mjs';
import {audioPorts} from './audio-ports.mjs';

export function parseArgs(args){
 const flags=['--run','--db','--adapter-module','--adapter-config'];
 if(args.length!==7||args[0]!==flags[0]||!flags.slice(1).every((flag,i)=>args[1+2*i]===flag&&isAbsolute(args[2+2*i])&&resolve(args[2+2*i])===args[2+2*i]))
  throw Error('AUDIO_EXPLICIT_CONFIG_REQUIRED');
 return {dbPath:args[2],modulePath:args[4],configPath:args[6]};
}
export async function residentAudio({dbPath,pds,adapters,composeCaption,composeLyrics,composeTts,composeDialogue,guidedDialogue=false,signal,log=console.log,pause=delay}){
 assertDatabasePath(dbPath);
 const hasBgm=typeof adapters?.bgm==='function',hasSeparate=typeof adapters?.separate==='function',base={dbPath,pds,adapters,composeCaption,composeLyrics,composeTts,composeDialogue,guidedDialogue,signal};
 const lifecycle=adapters?.[audioLifecycle],hasEffect=typeof adapters?.effect==='function',hasTtsVoice=typeof adapters?.ttsVoice==='function',hasTtsDialogue=typeof adapters?.ttsDialogue==='function';
 let ready=false,pulsing=false,last;
 const pulse=async()=>{
  if(ready&&!signal.aborted&&!pulsing){
   pulsing=true;
   try{await pds.heartbeat(signal);}catch{}finally{pulsing=false;}
  }
 };
 const timer=setInterval(()=>void pulse(),60000);timer.unref();
 try{
  while(!signal.aborted){
   let r;
   try{
    const previouslyReady=ready;
    const generationReady=hasBgm&&await pds.capability(signal);
    const separationReady=hasSeparate&&await pds.capabilitySeparate(signal);
    const effectReady=hasEffect&&await pds.capabilityEffect(signal);
    const ttsVoiceReady=hasTtsVoice&&await pds.capabilityTtsVoice(signal);
    const ttsDialogueReady=hasTtsDialogue&&await pds.capabilityTtsDialogue(signal);
    ready=generationReady||separationReady||effectReady||ttsVoiceReady||ttsDialogueReady;
    if(ready&&!previouslyReady)void pulse();
    const target=ready&&!signal.aborted&&nextAudioFromPath(dbPath,{generate:generationReady,separate:separationReady,effect:effectReady,ttsVoice:ttsVoiceReady,ttsDialogue:ttsDialogueReady});
    if(target){
     lifecycle?.beginTask();
     try{r=await runAudioFromPath({...base,...target});}
     finally{lifecycle?.endTask();}
    }else r={state:ready?'idle':'not_ready'};
   }catch{r={state:'blocked',code:'AUDIO_EXACT_TASK_REJECTED'};}
   const {state,code,taskId,providerPhase,providerCode,targetDurationSeconds,actualDurationSeconds,targetReached}=r;
   const line=JSON.stringify({service:'audio-worker',state,code,taskId,providerPhase,providerCode,targetDurationSeconds,actualDurationSeconds,targetReached});
   if(last!==line){log(line);last=line;}
   if(!signal.aborted)await pause(1000,undefined,{signal}).catch(e=>{if(e.name!=='AbortError')throw e;});
  }
 }finally{clearInterval(timer);await lifecycle?.close();}
}
async function main(){
 const {dbPath,modulePath,configPath}=parseArgs(process.argv.slice(2));
 assertDatabasePath(dbPath);
 const {loadAudioAdapters}=await import(pathToFileURL(modulePath).href);
 const configured=await loadAudioAdapters(configPath);
 const adapters={...configured,
  ...(availableQwenTtsVoiceRuntime()?{ttsVoice:createTtsVoiceAdapter()}:{}),
  ...(availableTtsDialogueRuntime()?{ttsDialogue:createTtsDialogueAdapter()}:{}),
  ...(configured[audioLifecycle]?{[audioLifecycle]:configured[audioLifecycle]}:{})}; // trusted deployment-owned module/config, never request-configurable
 const stop=new AbortController();
 process.once('SIGTERM',()=>stop.abort());process.once('SIGINT',()=>stop.abort());
 await residentAudio({dbPath,pds:audioPorts(),adapters,composeCaption:createCaptionComposer(),composeLyrics:createLyricsComposer(),composeTts:createTtsPerformanceComposer(),composeDialogue:createGuidedTtsDialogueComposer(),guidedDialogue:true,signal:stop.signal});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(()=>{console.error('AUDIO_START_FAILED');process.exitCode=1;});
