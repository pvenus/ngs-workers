import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {accessSync,constants} from 'node:fs';
import {normalizeV2vRenderedSheet,prepareV2vBaseSheet,verifyV2vRenderedSheet,cutSpritesheet,v2vSheetGeometry,pngSheetShape} from './npc-spritesheet-layout.mjs';

const ffmpeg=process.env.FFMPEG_BIN??'/opt/homebrew/bin/ffmpeg';
const run=(args,input)=>execFileSync(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-threads','1',...args],{input,maxBuffer:24*1024*1024});
for(const count of [9,12,16])test('real PNG: single sheet and ordered transparent cells · '+count,async t=>{
 try{accessSync(ffmpeg,constants.X_OK);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const cards=Array.from({length:count},(_,i)=>{
  const w=60,h=75,bytes=Buffer.alloc(w*h*4);
  for(let y=28;y<57;y++)for(let x=18;x<42;x++){
   const p=(y*w+x)*4;bytes[p]=i*15;bytes[p+1]=75;bytes[p+3]=255;
  }
  return run(['-f','rawvideo','-pixel_format','rgba','-video_size','60x75','-i','pipe:0','-frames:v','1',
   '-threads','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],bytes);
 });
 const guide=await prepareV2vBaseSheet(cards,{ffmpeg,frameCount:count});
 await verifyV2vRenderedSheet(guide,{ffmpeg,frameCount:count});
 assert.equal(await normalizeV2vRenderedSheet(guide,{ffmpeg}),guide);
 const renderAt=(w,h,src=guide)=>run(['-i','pipe:0','-vf','scale='+w+':'+h+':flags=neighbor',
  '-frames:v','1','-threads','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],src);
 const native=renderAt(1254,1254),saved=Buffer.from(native);
 const reduced=await normalizeV2vRenderedSheet(native,{ffmpeg});
 assert.deepEqual(pngSheetShape(native),{width:1254,height:1254});
 assert.deepEqual(native,saved);
 assert.deepEqual(pngSheetShape(reduced),{width:1024,height:1024});
 await verifyV2vRenderedSheet(reduced,{ffmpeg,frameCount:count});
 await assert.rejects(normalizeV2vRenderedSheet(renderAt(1254,1200),{ffmpeg}),/SHEET_LAYOUT_INVALID/u);
 await assert.rejects(normalizeV2vRenderedSheet(renderAt(900,900),{ffmpeg}),/SHEET_LAYOUT_INVALID/u);
 await assert.rejects(normalizeV2vRenderedSheet(native.subarray(0,200),{ffmpeg}),/SHEET_DECODE_INVALID/u);
 await assert.rejects(verifyV2vRenderedSheet(guide.subarray(0,200),{ffmpeg,frameCount:count}),/SHEET_DECODE_INVALID/u);
 const base=run(['-i','pipe:0','-vf','scale=2048:2048:flags=neighbor','-frames:v','1','-threads','1','-pix_fmt','rgba',
  '-c:v','png','-f','image2pipe','pipe:1'],reduced);
 await verifyV2vRenderedSheet(base,{ffmpeg,frameCount:count,expectedSize:2048});
 await assert.rejects(verifyV2vRenderedSheet(base,{ffmpeg,frameCount:count}),err=>{
  assert.equal(err.message,'NPC_SPRITESHEET_SHEET_LAYOUT_INVALID');
  assert.deepEqual(err.sheetDimensions,{width:2048,height:2048,expectedSize:1024});
  return true;
 });
 const geometry=v2vSheetGeometry(2048,count);
 const rectangular=await cutSpritesheet(base,{geometry,ffmpeg});
 const frames=await cutSpritesheet(base,{geometry,squareFrames:true,ffmpeg});
 assert.equal(frames.length,count);
 for(const [i,frame] of frames.entries()){
  const rawWidth=Math.floor(2048/geometry.columns),rawHeight=Math.floor(2048/geometry.rows);
  const width=Math.max(rawWidth,rawHeight),height=width;
  assert.deepEqual(pngSheetShape(frame),{width,height});
  const px=run(['-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],frame);
  const original=run(['-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],rectangular[i]);
  const ox=Math.floor((width-rawWidth)/2),oy=Math.floor((height-rawHeight)/2),expected=Buffer.alloc(px.length);
  for(let y=0;y<rawHeight;y++)original.copy(expected,((y+oy)*width+ox)*4,y*rawWidth*4,(y+1)*rawWidth*4);
  assert.deepEqual(px,expected,'square export only adds transparent pixels');
  const center=4*(width*Math.floor(height/2)+Math.floor(width/2));
  assert.equal(px[3],0);assert.equal(px[center+3],255);
  assert.ok(Math.abs(px[center]-i*15)<=1);
 }
});
