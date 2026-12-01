import assert from 'node:assert/strict';
import test from 'node:test';
import {npcI2vReferenceInfo,npcI2vStages,npcI2vSchema,validateNpcI2v} from './npc-i2v-contract.mjs';
import {npcI2vSeed} from './npc-i2v-worker.mjs';
import {buildWanI2VGraph,NPC_I2V_DRAFT} from './i2v-wan-graph.mjs';
test('new official I2V requests vary seed; retries preserve it and the sampling graph uses it',()=>{
 const ids=Array.from({length:25},(_,i)=>'request.official.'+i.toString(16).padStart(64,'0'));
 const seeds=ids.map(npcI2vSeed);
 assert.equal(new Set(seeds).size,25);
 assert.deepEqual(ids.map(npcI2vSeed),seeds);
 assert.ok(seeds.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=2**48-1));
 assert.equal(buildWanI2VGraph({width:480,height:480,length:17,profile:NPC_I2V_DRAFT,motionPrompt:'Dynamic fantasy sprite action.',seed:seeds[0]})['9'].inputs.noise_seed,seeds[0]);
 assert.throws(()=>npcI2vSeed('not-an-id'));
});

test('I2V accepts ordinary and dedicated sprite portrait stages without changing direction or path ownership',()=>{
 const npcId='npc.seojin', base={schemaVersion:npcI2vSchema,projectId:'binari',npcId,name:'달리기',motionPrompt:'제자리에서 달리기.\n발 기준점 유지.'};
 for(const stage of npcI2vStages)for(const [scope,sourceId] of [
  ['production/combat','named-combat'],['expansions/standard-combat','standard-combat']]){
  const referencePath=`npcs/${npcId}/assets/portraits/${scope}/se/${stage}.png`;
  assert.deepEqual(npcI2vReferenceInfo(referencePath,npcId),{sourceId,direction:'se',stage});
  const payload={...base,portrait:{referencePath,sha256:'a'.repeat(64)}};
  assert.equal(validateNpcI2v(payload),payload);
  assert.throws(()=>validateNpcI2v({...payload,npcId:'npc.other'}));
  assert.throws(()=>validateNpcI2v({...payload,portrait:{...payload.portrait,referencePath:referencePath.replace('/se/','/w/')}}));
 }
});
