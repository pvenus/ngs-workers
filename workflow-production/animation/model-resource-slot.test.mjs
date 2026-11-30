import test from 'node:test';
import assert from 'node:assert/strict';
import {availableFromVmStat,modelScheduler} from './model-resource-slot.mjs';
import {setTimeout as pause} from 'node:timers/promises';

function ports(allowPair=()=>true){
 const held=new Set(),keys={base:1,gate:2,roles:{animation:3,upscale:4}};
 const acquire=async port=>{
  if(held.has(port))throw Object.assign(Error('in use'),{code:'EADDRINUSE'});
  held.add(port);
  return {port,release:async()=>assert.equal(held.delete(port),true)};
 };
 return {held,acquire,lock:modelScheduler({ports:keys,acquire,allowPair,wait:()=>pause(1)})};
}
const opt=(role,eligible=true,enabled=true)=>({role,eligible,enabled});

test('memory proof is strict and uses host page size',()=>{
 assert.equal(availableFromVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 1.\nPages inactive: 2.\nPages speculative: 3.'),98304);
 assert.equal(availableFromVmStat('memory pressure unknown'),0);
});
test('default and unset coordination cannot overlap',async()=>{
 const {lock}=ports();
 const first=await lock(opt('animation',true,false));
 assert.equal(await lock(opt('upscale',true,false)),null);
 assert.equal(await lock(opt('upscale')),null);
 await first.release();
});
test('exact eligible peers overlap; serial work and other consumers remain excluded until the sibling stops',async()=>{
 const {lock,held}=ports();
 const wan=await lock(opt('animation')),upscale=await lock(opt('upscale'));
 assert.ok(wan&&upscale);
 assert.equal(await lock(opt('upscale')),null);
 assert.equal(await lock(opt('upscale',false)),null);
 assert.equal(await lock(),null);
 const releasing=wan.release();
 await pause(5);
 assert.ok(held.has(1));
 assert.equal(await lock(),null);
 await upscale.release();await releasing;
 assert.deepEqual([...held],[]);
});
test('low memory only permits serial operation',async()=>{
 const {lock}=ports(()=>false);
 const first=await lock(opt('animation'));
 assert.equal(await lock(opt('upscale')),null);
 await first.release();
 const next=await lock(opt('upscale'));assert.ok(next);await next.release();
});
test('exclusive lanes do not publish a mate and cannot join as second role',async()=>{
 const {lock}=ports();
 const serial=await lock(opt('animation',false));
 assert.equal(await lock(opt('upscale')),null);
 await serial.release();
 const first=await lock(opt('upscale'));
 assert.equal(await lock(opt('animation',false)),null);
 await first.release();
});
test('unexpected native-process ownership or surviving peer blocks new inference',async()=>{
 const {lock,acquire}=ports();
 const animation=await lock(opt('animation'));await animation.quarantine();
 assert.equal(await lock(opt('upscale')),null);
 const surviving=ports(),orphan=await surviving.acquire(4);
 assert.equal(await surviving.lock(opt('animation')),null);
 await orphan.release();
});

test('role acquisition and release work through actual loopback listeners',async()=>{
 const {acquireHostSlot}=await import('./model-resource-slot.mjs');
 const reserved=await Promise.all([0,0,0,0].map(acquireHostSlot)),[base,gate,animation,upscale]=reserved.map(x=>x.port);
 await Promise.all(reserved.map(x=>x.release()));
 const lock=modelScheduler({ports:{base,gate,roles:{animation,upscale}},allowPair:()=>true});
 const u=await lock(opt('upscale')),w=await lock(opt('animation'));
 assert.ok(u&&w&&w.paired);
 assert.equal(await lock(),null);
 await w.release();await u.release();
});
