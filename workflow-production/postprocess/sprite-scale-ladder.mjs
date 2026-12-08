// Worker contract only: pass the existing alpha-safe, temporal NPC 2× model adapter.
// CommitStage must transactionally persist one validated stage. No final metadata is
// published by this function; callers publish the manifest only once all stages exist.
export const spriteScales = Object.freeze([1, 2, 4, 8]);

export function selectSpriteScale(displayScale) {
  if (!Number.isFinite(displayScale) || displayScale <= 0) throw Error('SPRITE_DISPLAY_SCALE_INVALID');
  let chosen = 1;
  for (const next of spriteScales.slice(1)) {
    if (displayScale < (chosen + next) / 2) break;
    chosen = next;
  }
  return chosen;
}

export function frameShape(png) {
  if (!Buffer.isBuffer(png) || png.length < 24 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR')
    throw Error('SPRITE_SCALE_FRAME_PNG_INVALID');
  return [png.readUInt32BE(16),png.readUInt32BE(20)];
}

export async function buildSpriteScaleLadder(baseFrames, {upscale2x,commitStage,signal}) {
  const [w,h] = frameShape(baseFrames[0]);
  if (!w || !h || w>256 || h>256 || baseFrames.length !== 16) throw Error('SPRITE_SCALE_BASE_INVALID');
  if (typeof upscale2x !== 'function' || typeof commitStage !== 'function') throw Error('SPRITE_SCALE_PORT_REQUIRED');
  let frames = baseFrames;
  const levels=[];
  for (const scale of spriteScales) {
    signal?.throwIfAborted();
    const width=w*scale,height=h*scale;
    if (scale!==1) frames=await upscale2x({frames,width:width/2,height:height/2,signal});
    signal?.throwIfAborted();
    if (!Array.isArray(frames) || frames.length!==16 || frames.some(f=>{
      const [fw,fh]=frameShape(f);
      return fw!==width || fh!==height;
    })) throw Error('SPRITE_SCALE_STAGE_GEOMETRY_INVALID');
    const stage=await commitStage({scale,width,height,columns:4,rows:4,frames,signal});
    if (!stage) throw Error('SPRITE_SCALE_STAGE_NOT_SAVED');
    levels.push(stage);
  }
  return levels;
}
