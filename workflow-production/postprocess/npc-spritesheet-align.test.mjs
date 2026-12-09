import test from 'node:test';
import assert from 'node:assert/strict';
import {alphaBounds,fitV2vMotionSequence} from './npc-spritesheet-align.mjs';

function shape(w,h,l,t,r,b){
 const bytes=Buffer.alloc(w*h*4);
 for(let y=t;y<b;y++)for(let x=l;x<r;x++){
  const i=(y*w+x)*4;bytes[i]=230;bytes[i+3]=255;
 }
 return bytes;
}
test('one union of every frame drives the same scale and translation',()=>{
 const frames=[shape(100,100,25,25,55,75),shape(100,100,30,45,60,75),shape(100,100,40,15,70,65)];
 const result=fitV2vMotionSequence(frames,100,100);
 assert.deepEqual(result.bounds,{left:25,top:15,right:70,bottom:75});
 assert.equal(result.scale,1.5);
 assert.deepEqual(result.characterSize,{width:67.5,height:90});
 const [standing,crouching,airborne]=result.frames.map(f=>alphaBounds(f,100,100));
 const height=b=>b.bottom-b.top;
 assert.ok(Math.abs(height(standing)-75)<=1);
 assert.ok(Math.abs(height(crouching)-45)<=1);
 assert.ok(Math.abs(height(airborne)-75)<=1);
 assert.equal(standing.bottom,95);assert.equal(crouching.bottom,95);
 assert.equal(airborne.bottom,80);
 assert.ok(Math.abs(airborne.left-standing.left-22.5)<=1);
 assert.equal(airborne.top,5);
});
test('wide union is constrained by width without scaling any frame individually',()=>{
 const frames=[shape(100,80,1,18,99,55),shape(100,80,22,10,81,50)];
 const {frames:fitted,scale}=fitV2vMotionSequence(frames,100,80);
 assert.equal(scale,90/98);
 const [a,b]=fitted.map(f=>alphaBounds(f,100,80));
 assert.ok(a.left>=4&&a.right<=96);
 assert.ok(a.bottom>b.bottom);
 assert.ok(Math.abs((b.right-b.left)-59*scale)<=2);
 assert.throws(()=>fitV2vMotionSequence([frames[0],Buffer.alloc(32000)],100,80),/EMPTY_FRAME_2/);
});
test('nonintegral margins round up and preserve a transparent 5% gutter on every side',()=>{
 const w=256,h=341;
 const frame=shape(w,h,10,7,245,333);
 const {frames:[out],bounds}=fitV2vMotionSequence([frame],w,h);
 assert.deepEqual(bounds,{left:10,top:7,right:245,bottom:333});
 const visible=alphaBounds(out,w,h,1),mx=Math.ceil(w*.05),my=Math.ceil(h*.05);
 assert.ok(visible.left>=mx&&visible.right<=w-mx&&visible.top>=my&&visible.bottom<=h-my);
});

test('native center-relative crop is unchanged by target shape and fewer cells allow taller sprites',()=>{
 const w=140,h=230,frames=[shape(w,h,45,34,83,198),shape(w,h,57,20,96,182)];
 const results=[[256,256],[256,341],[341,341]].map(([outputWidth,outputHeight])=>
  fitV2vMotionSequence(frames,w,h,{outputWidth,outputHeight}));
 const [small,tall,large]=results;
 for(const x of results){
  assert.deepEqual(x.center,{x:70,y:115});
  assert.deepEqual(x.offsets,{left:-25,right:26,top:-95,bottom:83});
 }
 assert.equal(tall.characterSize.height,305);
 assert.ok(tall.characterSize.height>small.characterSize.height);
 assert.equal(large.characterSize.height,tall.characterSize.height); // width is not the limiting edge
 const wide=[[256,256],[256,341],[341,341]].map(([outputWidth,outputHeight])=>
  fitV2vMotionSequence([shape(w,h,20,70,120,140)],w,h,{outputWidth,outputHeight}));
 assert.ok(wide[2].characterSize.width>wide[1].characterSize.width);
 assert.ok(wide[2].characterSize.height>wide[1].characterSize.height);
});
