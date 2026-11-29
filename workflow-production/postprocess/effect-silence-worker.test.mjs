import assert from 'node:assert/strict';
import test from 'node:test';
import {trimEffectWav} from './effect-silence-worker.mjs';
function make(frames,channels=1){
 const hz=8000,b=Buffer.alloc(44+frames.length*channels*2);
 b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
 b.writeUInt16LE(1,20);b.writeUInt16LE(channels,22);b.writeUInt32LE(hz,24);
 b.writeUInt32LE(hz*channels*2,28);b.writeUInt16LE(channels*2,32);b.writeUInt16LE(16,34);
 b.write('data',36);b.writeUInt32LE(b.length-44,40);
 frames.forEach((f,i)=>{(Array.isArray(f)?f:[f]).forEach((v,c)=>b.writeInt16LE(v,44+(i*channels+c)*2));});
 return b;
}
test('edge trim preserves original stereo frames and the entire interior pause',()=>{
 const frames=[...Array(100).fill([0,57]),[0,-58],...Array(400).fill([0,0]),[-32768,0],...Array(200).fill([0,0])];
 const raw=make(frames,2),out=trimEffectWav(raw);
 assert.equal(out.startFrame,76);
 assert.equal(out.wav.length,44+(526-76)*4);
 assert.deepEqual(out.wav.subarray(44),raw.subarray(44+76*4,44+526*4));
 assert.equal(out.wav.readUInt32LE(4),out.wav.length-8);
 assert.equal(out.wav.readUInt32LE(40),out.wav.length-44);
});
test('no qualifying edge leaves bytes identical and silent/invalid inputs are rejected',()=>{
 const raw=make([0,200,-200,0]);
 assert.equal(trimEffectWav(raw).wav,raw);
 assert.throws(()=>trimEffectWav(make(Array(100).fill(57))),/ALL_SILENT/);
 const malformed=Buffer.from(raw);malformed.writeUInt32LE(123,28);
 assert.throws(()=>trimEffectWav(malformed),/WAV_INVALID/);
});

test('existing cinematic crop poll uses a valid no-predecessor scope on an idle ledger',async t=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {mkdtempSync,realpathSync,chmodSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {nextCinematicCrop}=await import('./cinematic-crop-worker.mjs');
 const home=mkdtempSync(join(realpathSync(tmpdir()),'postprocess-poll-fixture-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const path=join(home,'workflow.sqlite'),db=new DatabaseSync(path);
 db.exec('CREATE TABLE workflow_runs(official_request_id,registered_at,state); CREATE TABLE workflow_tasks(task_id,official_request_id,status,retry_count,updated_at,result_ref,worker_type,task_type,task_key,depends_on_task_id)');
 db.close();chmodSync(path,0o600);
 assert.equal(nextCinematicCrop(path),null);
});
