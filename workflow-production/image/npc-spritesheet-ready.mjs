// Owner-private feature proof scoped to the existing local Image Worker slot.
import {accessSync,constants,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export function startSpriteSheetReadiness(root,{clock=Date.now,intervalMs=45000,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const marker=join(root,'npc-spritesheet-ready.json');
 let enabled=false,last;
 const remove=()=>{
  try{if(last&&readFileSync(marker,'utf8')===last)unlinkSync(marker);}catch{}
  last=undefined;
 };
 const write=()=>{
  if(!enabled)return;
  const temp=marker+'.'+randomUUID();
  try{
   accessSync(ffmpeg,constants.X_OK);
   const data=JSON.stringify({schemaVersion:'workflow.npc-spritesheet-renderer-ready.v3',provider:'codex-native-imagegen',checkedAt:clock()});
   writeFileSync(temp,data,{flag:'wx',mode:0o600});
   renameSync(temp,marker);last=data;
  }catch{remove();try{unlinkSync(temp);}catch{}}
 };
 const timer=setInterval(write,intervalMs);timer.unref();
 return {
  setReady(v){const changed=enabled!==v;enabled=v;if(changed)(enabled?write:remove)();},
  close(){clearInterval(timer);enabled=false;remove();}
 };
}
