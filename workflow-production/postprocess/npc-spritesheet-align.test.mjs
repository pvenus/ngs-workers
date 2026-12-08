import test from 'node:test';
import assert from 'node:assert/strict';
import {alphaBounds,fitV2vMotionCell,fitV2vDrawingCell} from './npc-spritesheet-align.mjs';

function shape(w,h,l,t,r,b){
 const bytes=Buffer.alloc(w*h*4);
 for(let y=t;y<b;y++)for(let x=l;x<r;x++){
  const i=(y*w+x)*4;bytes[i]=230;bytes[i+3]=255;
 }
 return bytes;
}
test('small pose grows to about 5% vertical padding without width or aspect distortion',()=>{
 const source=shape(100,100,40,40,60,80),result=fitV2vMotionCell(source,100,100,0);
 const b=alphaBounds(result.frame,100,100);
 assert.deepEqual(b,result.box);
 assert.ok(Math.abs(b.top-5)<=2);assert.ok(Math.abs(b.bottom-95)<=2);
 assert.ok(Math.abs((b.bottom-b.top)/(b.right-b.left)-2)<.08);
});
test('wide pose avoids cutting parts and realigns generated foot to the corresponding pose',()=>{
 const source=shape(100,100,1,15,99,52),result=fitV2vMotionCell(source,100,100,0);
 assert.ok(result.box.left>=4&&result.box.right<=96);
 const rendered=shape(100,100,22,35,81,56);
 const aligned=alphaBounds(fitV2vDrawingCell(rendered,100,100,result.box,0),100,100);
 assert.ok(Math.abs(aligned.bottom-result.box.bottom)<=1);
 assert.throws(()=>fitV2vDrawingCell(Buffer.alloc(40000),100,100,result.box,0),/EMPTY_FRAME_1/);
});
