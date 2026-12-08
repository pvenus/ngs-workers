import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {accessSync,constants} from 'node:fs';
import {prepareV2vBaseHalves,assembleV2vBaseHalves,verifyV2vRenderedHalf,cutSpritesheet,nativeGrid,pngSheetShape} from './npc-spritesheet-layout.mjs';

const ffmpeg=process.env.FFMPEG_BIN??'/opt/homebrew/bin/ffmpeg';
const run=(args,input)=>execFileSync(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-threads','1',...args],{input,maxBuffer:24*1024*1024});
test('real PNG path divides two ordered wide plates then emits 2048px sheet and sixteen transparent 512px cells',async t=>{
 try{accessSync(ffmpeg,constants.X_OK);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const cards=Array.from({length:16},(_,i)=>{
  const w=60,h=75,bytes=Buffer.alloc(w*h*4);
  for(let y=28;y<57;y++)for(let x=18;x<42;x++){
   const p=(y*w+x)*4;bytes[p]=i*15;bytes[p+1]=75;bytes[p+3]=255;
  }
  return run(['-f','rawvideo','-pixel_format','rgba','-video_size','60x75','-i','pipe:0','-frames:v','1',
   '-threads','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],bytes);
 });
 const {halves,boxes}=await prepareV2vBaseHalves(cards,{ffmpeg});
 assert.deepEqual(halves.map(x=>pngSheetShape(x)),[{width:2048,height:1024},{width:2048,height:1024}]);
 assert.equal(boxes.length,16);assert.ok(boxes.every(x=>Math.abs(x.top-26)<3&&Math.abs(x.bottom-486)<3));
 // Providers can return landscape 3:2; a width-only mismatch must still produce eight intact source cells.
 const drafts=halves.map(half=>run(['-i','pipe:0','-vf','scale=1536:1024','-frames:v','1','-threads','1','-pix_fmt','rgba',
  '-c:v','png','-f','image2pipe','pipe:1'],half));
 for(const draft of drafts)await verifyV2vRenderedHalf(draft,{ffmpeg});
 await assert.rejects(verifyV2vRenderedHalf(drafts[0].subarray(0,200),{ffmpeg}),/HALF_DECODE_INVALID/u);
 const empty=run(['-f','lavfi','-i','color=black@0:s=64x32,format=rgba','-frames:v','1','-threads','1',
  '-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1']);
 await assert.rejects(verifyV2vRenderedHalf(empty,{ffmpeg}),/HALF_CELL_1_ALPHA_INVALID/u);
 const base=await assembleV2vBaseHalves(drafts,boxes,{ffmpeg});
 assert.deepEqual(pngSheetShape(base),{width:2048,height:2048});
 const frames=await cutSpritesheet(base,{geometry:nativeGrid(2048,2048),ffmpeg});
 assert.equal(frames.length,16);
 for(const [i,frame] of frames.entries()){
  assert.deepEqual(pngSheetShape(frame),{width:512,height:512});
  const px=run(['-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],frame);
  assert.equal(px[3],0);assert.equal(px[4*(340*512+256)+3],255);
  assert.ok(Math.abs(px[4*(340*512+256)]-i*15)<=1);
 }
});
