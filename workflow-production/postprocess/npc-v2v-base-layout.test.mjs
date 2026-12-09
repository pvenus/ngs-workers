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
 const g=v2vSheetGeometry(1,count),geometry=v2vSheetGeometry(2,count);
 assert.deepEqual(pngSheetShape(guide),{width:g.width,height:g.height});
 assert.equal(await normalizeV2vRenderedSheet(guide,{ffmpeg,frameCount:count}),guide);
 const renderAt=(w,h,src=guide)=>run(['-i','pipe:0','-vf','scale='+w+':'+h+':flags=neighbor',
  '-frames:v','1','-threads','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],src);
 const [rw,rh]=count===12?[1472,1104]:[1254,1254];
 const native=renderAt(rw,rh),saved=Buffer.from(native);
 const reduced=await normalizeV2vRenderedSheet(native,{ffmpeg,frameCount:count});
 assert.deepEqual(pngSheetShape(native),{width:rw,height:rh});
 assert.deepEqual(native,saved);
 assert.deepEqual(pngSheetShape(reduced),{width:g.width,height:g.height});
 await verifyV2vRenderedSheet(reduced,{ffmpeg,frameCount:count});
 await assert.rejects(normalizeV2vRenderedSheet(renderAt(2,2),{ffmpeg,frameCount:count}),/SHEET_LAYOUT_INVALID/u);
 await assert.rejects(normalizeV2vRenderedSheet(native.subarray(0,200),{ffmpeg,frameCount:count}),/SHEET_DECODE_INVALID/u);
 await assert.rejects(verifyV2vRenderedSheet(guide.subarray(0,200),{ffmpeg,frameCount:count}),/SHEET_DECODE_INVALID/u);
 const base=renderAt(geometry.width,geometry.height,reduced);
 await verifyV2vRenderedSheet(base,{ffmpeg,frameCount:count,scale:2});
 await assert.rejects(verifyV2vRenderedSheet(base,{ffmpeg,frameCount:count}),err=>{
  assert.equal(err.message,'NPC_SPRITESHEET_SHEET_LAYOUT_INVALID');
  assert.deepEqual(err.sheetDimensions,{width:geometry.width,height:geometry.height,expectedWidth:g.width,expectedHeight:g.height});
  return true;
 });
 const frames=await cutSpritesheet(base,{geometry,ffmpeg});
 assert.equal(frames.length,count);
 for(const [i,frame] of frames.entries()){
  const width=geometry.width/geometry.columns,height=geometry.height/geometry.rows;
  assert.equal(width,height);
  assert.deepEqual(pngSheetShape(frame),{width,height});
  const px=run(['-i','pipe:0','-frames:v','1','-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],frame);
  const center=4*(width*Math.floor(height/2)+Math.floor(width/2));
  assert.equal(px[3],0);assert.equal(px[center+3],255);
  assert.ok(Math.abs(px[center]-i*15)<=1);
 }
});

test('native 3:2 provider result keeps order and uniform pose scale in the 4:3 atlas',async t=>{
 try{accessSync(ffmpeg,constants.X_OK);}catch{t.skip('FFmpeg is not installed in the deployment path');return;}
 const width=1536,height=1024,pixels=Buffer.alloc(width*height*4),g=v2vSheetGeometry(1,12);
 // Raw provider-like 4×3 grid with square poses; no pre-distortion via image scaling.
 for(let i=0;i<12;i++){
  const x=384*(i%4)+110,y=Math.floor(height/3*Math.floor(i/4))+100;
  for(let j=0;j<90;j++)for(let k=0;k<90;k++){
   const p=((y+j)*width+x+k)*4;
   pixels.writeUInt32LE((0xff000000|0x1c1900|i*17)>>>0,p);
  }
 }
 const native=run(['-f','rawvideo','-pixel_format','rgba','-video_size','1536x1024','-i','pipe:0',
  '-frames:v','1','-pix_fmt','rgba','-c:v','png','-f','image2pipe','pipe:1'],pixels);
 const normalized=await normalizeV2vRenderedSheet(native,{ffmpeg,frameCount:12});
 assert.deepEqual(pngSheetShape(normalized),{width:1180,height:885});
 await verifyV2vRenderedSheet(normalized,{ffmpeg,frameCount:12});
 const frames=await cutSpritesheet(normalized,{geometry:g,ffmpeg});
 for(const [i,frame] of frames.entries()){
  const raw=run(['-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],frame);
  const xy=[];
  for(let j=0;j<295;j++)for(let k=0;k<295;k++){
   const p=(j*295+k)*4;
   if(raw[p+3]>=128){xy.push([k,j]);assert.equal(raw[p],i*17);}
  }
  assert.ok(xy.length);
  const xs=xy.map(([x])=>x),ys=xy.map(([,y])=>y);
  const w=Math.max(...xs)-Math.min(...xs)+1,h=Math.max(...ys)-Math.min(...ys)+1;
  assert.ok(Math.abs(w-h)<=1,'source circle/square is not stretched: '+w+'x'+h);
  assert.ok(Math.abs(w-90*295/384)<=1,'one common scale');
  assert.ok(Math.abs(Math.min(...ys)-(100*295/384+(295-1024/3*295/384)/2))<=2,'relative vertical placement');
  assert.equal(raw[3],0,'transparent padding');
 }
});
