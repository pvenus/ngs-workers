import test from 'node:test';
import assert from 'node:assert/strict';
import {publishSpriteScaleLadder} from './sprite-scale-publish.mjs';
const png=w=>{
 const b=Buffer.alloc(33);
 Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(13,8);
 b.write('IHDR',12);b.writeUInt32BE(w,16);b.writeUInt32BE(w,20);
 return b;
};
const base=Array.from({length:16},()=>png(256));
const upscale2x=({frames,width})=>frames.map(()=>png(width*2));
const makePreview=()=>png(1024);
test('writes 68 files individually before final manifest',async()=>{
 const written=[];
 const result=await publishSpriteScaleLadder(base,{upscale2x,makePreview,
  writeAsset(file){written.push([file.scale,file.name]);return {...file,bytes:file.bytes.length};},
  publishManifest(manifest){assert.equal(written.length,68);return manifest;}
 });
 assert.equal(result.scaleLevels.length,4);
 assert.equal(result.scaleLevels[3].width,2048);
 assert.equal(result.scaleLevels[3].frames.length,16);
 assert.deepEqual(written.slice(-2),[[8,'frame-15'],[8,'preview']]);
});
test('an uncertain asset save cannot publish the manifest',async()=>{
 await assert.rejects(publishSpriteScaleLadder(base,{upscale2x,makePreview,
  writeAsset(file){return file.scale===8&&file.name==='frame-9'?null:{...file,bytes:file.bytes.length};},
  publishManifest(){assert.fail('unverified assets must never be published');}
 }),/ASSET_SAVE_UNVERIFIED/);
});
