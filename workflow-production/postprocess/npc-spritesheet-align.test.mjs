import {strict as assert} from 'node:assert';
import test from 'node:test';
import {alphaBounds,prepareMotionReferenceFrame,matchRecordedMargins} from './npc-spritesheet-align.mjs';
import {buildSpriteScaleLadder,selectSpriteScale} from './sprite-scale-ladder.mjs';
const png=(w,h)=>{
 const b=Buffer.alloc(33);
 Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12);
 b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);return b;
};
test('alignment retains reference bottom and minimum horizontal room on wide frames',()=>{
 const w=256,h=256, rgba=Buffer.alloc(w*h*4);
 for(let y=35;y<220;y++)for(let x=0;x<w;x++)rgba[(y*w+x)*4+3]=255;
 const bounds=alphaBounds(prepareMotionReferenceFrame(rgba,w,h,0).frame,w,h);
 const bodyW=bounds.right-bounds.left;
 assert.ok(bounds.left>=bodyW*.05-1);
 assert.ok(w-bounds.right>=bodyW*.05-1);
 assert.equal(bounds.bottom,220);
});
test('post-generation alignment uses saved distinct left and right proportions',()=>{
 const w=128,h=128,rect=(l,t,r,b)=>{
  const rgba=Buffer.alloc(w*h*4);
  for(let y=t;y<b;y++)for(let x=l;x<r;x++)rgba[(y*w+x)*4+3]=255;
  return rgba;
 };
 const reference=prepareMotionReferenceFrame(rect(16,64,112,112),w,h,0);
 assert.deepEqual(reference.margins,{left:16/128,right:16/128,foot:112/128});
 const asymmetric=prepareMotionReferenceFrame(rect(15,70,95,112),w,h,1);
 assert.notEqual(asymmetric.margins.left,asymmetric.margins.right);
 for(const generated of [rect(30,70,70,90),rect(5,30,105,80)]){
  const moved=alphaBounds(matchRecordedMargins(generated,asymmetric.margins,w,h,1),w,h);
  assert.ok(Math.abs(moved.left-15)<=1);
  assert.ok(Math.abs(moved.right-95)<=1);
  assert.ok(Math.abs(moved.bottom-112)<=1);
 }
 assert.throws(()=>matchRecordedMargins(rect(30,0,55,120),asymmetric.margins,w,h,1),/FRAME_OVERFLOW_2/);
});
test('select at midpoints, preferring higher tier on equality',()=>{
 const pairs=[[.25,1],[1.49,1],[1.5,2],[2.99,2],[3,4],[5.99,4],[6,8],[11.99,8],[12,8],[25,8]];
 assert.deepEqual(pairs.map(([n])=>selectSpriteScale(n)),pairs.map(([,x])=>x));
});
test('all scale levels reuse the previous output, in source frame order',async()=>{
 const base=Array.from({length:16},()=>png(256,256));
 let prev=base; const calls=[];
 const saved=await buildSpriteScaleLadder(base,{
  upscale2x({frames,width,height}){
   assert.equal(frames,prev);calls.push(width);
   prev=frames.map(()=>png(width*2,height*2));
   return prev;
  },
  commitStage({scale,width,height,frames}){
    assert.equal(frames,prev);
    assert.equal(width,256*scale);assert.equal(width,height);
    return scale;
  }
 });
 assert.deepEqual(calls,[256,512,1024]);
 assert.deepEqual(saved,[1,2,4,8]);
});
test('a malformed model result cannot publish the current scale or later scales',async()=>{
 const saved=[];
 await assert.rejects(buildSpriteScaleLadder(Array.from({length:16},()=>png(256,256)),{
  upscale2x:({frames})=>frames,
  commitStage:({scale})=>{saved.push(scale);return scale;}
 }),/STAGE_GEOMETRY/);
 assert.deepEqual(saved,[1]);
});
