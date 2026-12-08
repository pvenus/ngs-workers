import test from 'node:test';
import assert from 'node:assert/strict';
import {acquireUpscaleSlot,upscaleTick} from './upscale-worker.mjs';

test('one host lease allows only a single live upscale service',async t=>{
 const held=await acquireUpscaleSlot(0);t.after(()=>held.release());
 await assert.rejects(acquireUpscaleSlot(held.port),{code:'EADDRINUSE'});
});
test('the upscale tick only requests upscale phases and executes just one eligible head',async()=>{
 const seen=[],signal=new AbortController().signal;
 const result=await upscaleTick({dbPath:'/fixture',signal,model:{},sequence:{readyUpscale:async()=>true},
  npc:{ready:async()=>true}},{
  nextSequence:(_db,opts)=>{assert.deepEqual(opts,{lane:'upscale',allowUpscale:true});return {taskId:'sequence'};},
  nextNpc:(_db,mode)=>{assert.equal(mode,'up');return {taskId:'npc'};},
  pick:(_db,candidates)=>candidates,
  executeSequence:async(_db,job,_signal,options)=>{
   assert.equal(options.lane,'upscale');
   assert.equal(options.runI2V,undefined);
   assert.equal(options.runPixelCorrection,undefined);
   seen.push(job.taskId);return {state:'completed'};
  },
  executeNpc:()=>assert.fail('one job per tick'),
 });
 assert.deepEqual(seen,['sequence']);
 assert.equal(result.state,'completed');
});

test('staged NPC upscale starts with old animation holding the shared GPU lease',async t=>{
 const oldAnimation=await acquireUpscaleSlot(0);t.after(()=>oldAnimation.release());
 const signal=new AbortController().signal,seen=[];
 const result=await upscaleTick({dbPath:'/fixture',db:{},signal,local:()=>{},model:{},
  sequence:{readyUpscale:async()=>false},npc:{ready:async()=>false},
  acquireResource:()=>assert.fail('NPC lane must never query the animation lease'),
  onIndependent:({taskId})=>seen.push(taskId)},{
  nextStaged:(_db,stage)=>{assert.equal(stage,'upscale');return {taskId:'exact-stage'};},
  pick:(_db,candidates)=>candidates,
  executeStaged:async({job,stage})=>{
   assert.equal(stage,'upscale');assert.equal(job.taskId,'exact-stage');
   await assert.rejects(acquireUpscaleSlot(oldAnimation.port),{code:'EADDRINUSE'});
   return {state:'completed'};
  }});
 assert.deepEqual(seen,['exact-stage']);
 assert.deepEqual(result,{state:'completed'});
});

test('non-NPC stages preserve their existing lease and do not execute if busy',async()=>{
 const result=await upscaleTick({dbPath:'/fixture',signal:new AbortController().signal,model:{},
  sequence:{readyUpscale:async()=>true},npc:{ready:async()=>false},acquireResource:async()=>null},{
  nextSequence:()=>({taskId:'sequence'}),pick:(_db,candidates)=>candidates,
  executeSequence:async()=>assert.fail('must not render')});
 assert.deepEqual(result,{state:'idle'});
});

test('V2V cannot claim until the storage capability is ready and the GPU lease is acquired',async()=>{
 const signal=new AbortController().signal,history=[];
 let ready=false,available=false;
 const args={dbPath:'/fixture',signal,model:{},sequence:{readyUpscale:async()=>false},npc:{ready:async()=>false},
  sprites:{ready:async()=>ready,next:()=>{history.push('candidate');return {taskId:'v2v'};},
   run:async ({taskId})=>{history.push(taskId);return {state:'completed'};}},
  acquireResource:async()=>available?{release:async()=>history.push('released')}:null};
 const ports={pick:(_db,jobs)=>jobs};
 assert.deepEqual(await upscaleTick(args,ports),{state:'idle'});
 assert.deepEqual(history,[]);
 ready=true;
 assert.deepEqual(await upscaleTick(args,ports),{state:'idle'});
 assert.deepEqual(history,['candidate']);
 available=true;
 assert.deepEqual(await upscaleTick(args,ports),{state:'completed'});
 assert.deepEqual(history,['candidate','candidate','v2v','released']);
});
