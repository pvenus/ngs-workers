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
