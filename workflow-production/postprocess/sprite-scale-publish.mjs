import {createHash} from 'node:crypto';
import {buildSpriteScaleLadder,frameShape} from './sprite-scale-ladder.mjs';

import {alignV2vSpritesheet,cutSpritesheet,makeV2vSpritePreview,normalizeV2vOutput,v2vRolloutGeometry} from './npc-spritesheet-layout.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

// Ports are claim-scoped. A stage sends individual files, not a giant request
// containing 64 base64 PNGs. A single manifest makes the full result visible.
export async function publishSpriteScaleLadder(baseFrames,{
    upscale2x,makePreview,writeAsset,publishManifest,signal
}){
 for(const port of [upscale2x,makePreview,writeAsset,publishManifest]){
  if(typeof port!=='function')throw Error('SPRITE_SCALE_PORT_REQUIRED');
 }
 const scaleLevels=await buildSpriteScaleLadder(baseFrames,{
  upscale2x,signal,
  async commitStage({scale,width,height,frames}){
   async function put(name,bytes){
    signal?.throwIfAborted();
    const hash=sha(bytes);
    const receipt=await writeAsset({scale,name,sha256:hash,bytes,signal});
    if(receipt?.scale!==scale||receipt?.name!==name||receipt?.sha256!==hash||receipt?.bytes!==bytes.length)
     throw Error('SPRITE_SCALE_ASSET_SAVE_UNVERIFIED');
    return {sha256:hash,bytes:bytes.length};
   }
   const mapped=[];
   for(const [index,bytes] of frames.entries())mapped.push(await put('frame-'+index,bytes));
   const preview=await makePreview({scale,width,height,frames,signal});
   const [pw,ph]=frameShape(preview);
   if(pw!==1024||ph!==1024)throw Error('SPRITE_SCALE_OVERVIEW_INVALID');
   return {scale,width,height,preview:await put('preview',preview),frames:mapped};
  },
 });
 signal?.throwIfAborted();
 return publishManifest({columns:4,rows:4,frameCount:16,sourceWidth:1024,sourceHeight:1024,scaleLevels,signal});
}

// Candidate worker entry. Output only crosses the explicit claim-scoped ports.
export async function finalizeV2vSpriteLadder(raw,marginByFrame,{signal,ffmpeg,...ports}){
 const normalized=await normalizeV2vOutput(raw,{signal,ffmpeg});
 const aligned=await alignV2vSpritesheet(normalized,marginByFrame,{signal,ffmpeg});
 const frames=await cutSpritesheet(aligned,{geometry:v2vRolloutGeometry,signal,ffmpeg});
 return publishSpriteScaleLadder(frames,{...ports,signal,makePreview:options=>makeV2vSpritePreview({...options,ffmpeg})});
}
