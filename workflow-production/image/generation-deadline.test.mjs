import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {imageGenerationDeadline,buildImageGenerationPorts,imageGenerationTimeoutMs,imageGenerationTimeoutCode} from './generation-deadline.mjs';

test('generation has a 20 minute ceiling; never use the queue admission clock',async()=>{
 assert.equal(imageGenerationTimeoutMs,1_200_000);
 let now=0;
 const budget=imageGenerationDeadline({timeoutMs:1200,now:()=>now});
 const port=budget.wrap(async()=>{now+=600;return 'image';});
 now=50_000;
 assert.equal(await port({}), 'image');
 await assert.rejects(port({}),{message:imageGenerationTimeoutCode});
 assert.equal(budget.expired(),true);
});

test('stall aborts the model and suppresses its late image without touching the worker signal',async()=>{
 const admission=new AbortController(),budget=imageGenerationDeadline({timeoutMs:15});
 let child, saved=0;
 const {renderBackgroundLayer}=buildImageGenerationPorts({renderBackgroundLayer:async (input,{signal})=>{
  child=signal;await delay(50); return input;
 }},budget);
 await assert.rejects((async()=>{await renderBackgroundLayer('image',{signal:admission.signal});saved++;})(),{message:imageGenerationTimeoutCode});
 assert.equal(child.aborted,true);
 assert.equal(admission.signal.aborted,false);
 await delay(55);
 assert.equal(saved,0);
});

test('a valid result finishes the deadline before publication, including the production and adaptive shapes',async()=>{
 let now=0;
 const budget=imageGenerationDeadline({timeoutMs:1000,now:()=>now});
 const controller=new AbortController();
 let renderSignal;
 const options=buildImageGenerationPorts({pds:{publish:async()=>{now=3000;return {saved:true};}},
  renderProduction:async (a,b,c,signal)=>{assert.deepEqual([a,b,c],[1,2,3]);renderSignal=signal;return 'yes';},
  adaptiveStages:{separate:async(a,b,{signal})=>{assert.equal(signal.aborted,false);return a+b;}}},budget);
 assert.equal(await options.adaptiveStages.separate(1,2,{signal:controller.signal}),3);
 assert.equal(await options.renderProduction(1,2,3,controller.signal),'yes');
 assert.deepEqual(await options.pds.publish(),{saved:true});
 assert.equal(renderSignal.aborted,false);assert.equal(budget.expired(),false);
});

test('manual stop is not reported as a generation timeout',async()=>{
 const owner=new AbortController(),budget=imageGenerationDeadline({timeoutMs:200});
 const render=budget.wrap(async()=>new Promise(()=>{}));
 const result=render({}, {signal:owner.signal});owner.abort(Error('OWNER_STOP'));
 await assert.rejects(result,{message:'OWNER_STOP'});
 assert.equal(budget.expired(),false);
});
