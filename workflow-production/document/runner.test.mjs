import assert from 'node:assert/strict';
import test from 'node:test';
import {documentTick,parseArgs,executeOnce,watchOnce} from './runner.mjs';
import {localPorts} from './local-ports.mjs';
import {runSelectedDocument} from './worker.mjs';

const retired=['npc.preset','npc.plan-overview','npc.plan-portrait-art','npc.plan-representative',
 'npc.plan-idle','npc.plan-combat','npc.planning.add','npc.planning.update'];
const never=()=>assert.fail('retired operation must not claim, render or reach PDS');
const dbPath='/tmp/fixture.sqlite';
test('retired NPC operations cannot select, execute or construct a document job',async()=>{
 const pds=localPorts({transport:never});
 for(const operation of retired){
  assert.throws(()=>parseArgs(['--run','--db',dbPath,'--operation',operation]),/DOCUMENT_WORKER_EXPLICIT_MODE_REQUIRED/);
  assert.deepEqual(await executeOnce({dbPath,operation,pds,run:never}),{state:'not_claimable',code:'DOCUMENT_WORKER_PDS_UNAVAILABLE'});
  assert.deepEqual(await documentTick({dbPath,operation,pds,next:never,run:never,rendererFor:never}),{state:'idle'});
  await assert.rejects(runSelectedDocument({operation}),/WORKFLOW_DOCUMENT_OPERATION_DENIED/);
 }
});
test('document liveness uses the still-supported Master Concept capability',async()=>{
 const calls=[],pds=localPorts({async transport({path,method}){
  calls.push([path,method]);
  return method==='GET'?{enabled:true,schemaVersion:'workflow.concept-category-write.v1'}:{ok:true};
 }});
 assert.deepEqual(await watchOnce({dbPath,pds,probe:()=>true}),{ready:true,heartbeat:true});
 assert.deepEqual(calls,[['/v1/concept/category-workflow','GET'],['/api/service-heartbeat','POST']]);
});
test('draining leaves the next supported document untouched',async()=>{
 const stop=new AbortController();stop.abort();
 assert.deepEqual(await documentTick({dbPath,pds:{},admissionSignal:stop.signal,next:never,run:never}),{state:'stopping'});
});
