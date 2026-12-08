import test from 'node:test';
import assert from 'node:assert/strict';
import {accessSync,constants} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {packV2vReferenceSheet,pngSheetShape} from './npc-spritesheet-layout.mjs';
import {finalizeV2vSpriteLadder} from './sprite-scale-publish.mjs';

const ffmpeg=process.env.FFMPEG_BIN??'/opt/homebrew/bin/ffmpeg';
const convert=(args,input)=>execFileSync(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-threads','1',...args,
 '-frames:v','1','-threads','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','-'],{input,maxBuffer:24*1024*1024});
test('builds actual 4-tier PNG assets from a motion plate with an injected resize instead of AI',async t=>{
 try{accessSync(ffmpeg,constants.X_OK);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const motion=convert(['-f','lavfi','-i','color=black@0:s=256x256,format=rgba,drawbox=x=57:y=39:w=112:h=142:color=red:t=fill:replace=1']);
 const {png,margins}=await packV2vReferenceSheet(Array(16).fill(motion),{ffmpeg});
 const sizes=[],receipt=new Map();
 const manifest=await finalizeV2vSpriteLadder(png,margins,{ffmpeg,
  upscale2x({frames,width,height}){
   sizes.push(width);
   // Cache identical inputs in this fixture only. The worker receives 16 ordered output buffers.
   assert.ok(frames.every(f=>f.equals(frames[0])));
   const next=convert(['-f','image2pipe','-i','pipe:0','-vf','scale='+width*2+':'+height*2+':flags=neighbor'],frames[0]);
   return frames.map(()=>next);
  },
  writeAsset({bytes,...asset}){
   const expected=asset.name==='preview'?1024:256*asset.scale;
   const {width,height}=pngSheetShape(bytes);
   assert.equal(width,expected);assert.equal(height,expected);
   receipt.set(asset.scale+'/'+asset.name,bytes);
   return {...asset,bytes:bytes.length};
  },
  publishManifest(data){assert.equal(receipt.size,68);return data;}
 });
 assert.deepEqual(sizes,[256,512,1024]);
 assert.deepEqual(manifest.scaleLevels.map(x=>x.width),[256,512,1024,2048]);
});
