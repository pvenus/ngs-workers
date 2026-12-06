import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createAdaptiveBackgroundImageStages,adaptiveBackgroundConceptId} from './adaptive-background-stages.mjs';
const id='request.official.'+'a'.repeat(64), sha=x=>createHash('sha256').update(x).digest('hex');
test('renders one pinned source before vision, allows independent variable counts and rejects altered source',async()=>{
 const calls=[];
 const bytes=Buffer.from('exact full scene png fixture');
 const parts=Array.from({length:12},(_,i)=>({id:'part-'+i,band:i<5?'far':i<9?'middle':'near'}));
 const lane=createAdaptiveBackgroundImageStages(null,{
  async render(input){calls.push('render');assert.equal(input.role,'original');assert.match(input.prompt,/new opaque source image/);assert.equal(input.adaptiveOriginal,true);return bytes;},
  async plan(input){calls.push('plan');assert.equal(input.originalSha256,sha(bytes));assert.equal(Buffer.from(input.originalBase64,'base64').toString(),bytes.toString());
   return {schemaVersion:'ngs.background-layer-semantic-plan.v1',originalSha256:input.originalSha256,parts};}
 });
 const sourceClaim={requestId:id,stage:'source',title:'폐가',brief:'산길 대문',
  design:{categoryId:adaptiveBackgroundConceptId,markdown:'원본 기준',sha256:sha('원본 기준')}};
 const planClaim={requestId:id,stage:'plan',brief:sourceClaim.brief,sourceSha256:sha(bytes)};
 await assert.rejects(lane.plan(planClaim,null),/SOURCE_UNCONFIRMED/);
 const original=await lane.source(sourceClaim);
 await assert.rejects(lane.plan(planClaim,{...original,bytes:Buffer.from('different image')}),/SOURCE_UNCONFIRMED/);
 const planned=await lane.plan(planClaim,original);
 assert.deepEqual(planned.plan.parts,parts);assert.deepEqual(calls,['render','plan']);
 assert.deepEqual(Object.fromEntries(['far','middle','near'].map(b=>[b,parts.filter(p=>p.band===b).length])),{far:5,middle:4,near:3});
});
