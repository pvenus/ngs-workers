import assert from 'node:assert/strict';
import test from 'node:test';
import {npcI2vSeed} from './npc-i2v-worker.mjs';
import {buildWanI2VGraph,NPC_I2V_DRAFT} from './i2v-wan-graph.mjs';
test('new official I2V requests vary seed; retries preserve it and the sampling graph uses it',()=>{
 const ids=Array.from({length:25},(_,i)=>'request.official.'+i.toString(16).padStart(64,'0'));
 const seeds=ids.map(npcI2vSeed);
 assert.equal(new Set(seeds).size,25);
 assert.deepEqual(ids.map(npcI2vSeed),seeds);
 assert.ok(seeds.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=2**48-1));
 assert.equal(buildWanI2VGraph({width:480,height:320,length:17,profile:NPC_I2V_DRAFT,motionPrompt:'Dynamic fantasy sprite action.',seed:seeds[0]})['9'].inputs.noise_seed,seeds[0]);
 assert.throws(()=>npcI2vSeed('not-an-id'));
});
