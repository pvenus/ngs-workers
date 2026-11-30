import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFinalNpcAnimation} from './npc-animation-final.mjs';
const python=process.env.NPC_SCALE_TEST_PYTHON;
const source=(w,h)=>execFileSync(python,['-c',
 'from PIL import Image;import sys;im=Image.new("RGBA",tuple(map(int,sys.argv[1:])),(0,0,0,0));im.putpixel((20,20),(220,80,60,240));im.save(sys.stdout.buffer,format="PNG")',String(w),String(h)],{maxBuffer:1048576});
test('real Pillow final-only pipeline honors ordered chunks, size, alpha, and palette for both variants',{skip:!python},async()=>{
 const original=source(768,432),large=source(1536,864);
 const chunks=[];
 const finalize=createFinalNpcAnimation(python,async({frames,width,height,outputWidth,outputHeight})=>{
  assert.deepEqual([width,height,outputWidth,outputHeight],[768,432,1536,864]);
  chunks.push(frames.length);return frames.map(()=>large);
 });
 const out=await finalize({frames:Array(33).fill(original),width:768,height:432,presentation:'pixel',signal:new AbortController().signal});
 assert.deepEqual(chunks,[32,1]);
 assert.equal(out.frames.length,33);
 assert.equal(out.width,384);assert.equal(out.height,216);
 assert.ok(out.frames.every(frame=>frame.equals(out.frames[0])),'same content on both sides of chunk edge encodes identically');
 const plain=await finalize({frames:[original,original],width:768,height:432,presentation:'quarter',signal:new AbortController().signal});
 const masks=JSON.parse(execFileSync(python,['-c',
  'import sys,json,base64,io;from PIL import Image;print(json.dumps([list(Image.open(io.BytesIO(base64.b64decode(x))).getchannel("A").getdata()) for x in json.load(sys.stdin)]))'],
  {input:JSON.stringify([out.frames[0],plain.frames[0]].map(frame=>frame.toString('base64'))),maxBuffer:2*1048576}));
 assert.deepEqual(masks[0],masks[1]);
 assert.ok(masks[0].some(Boolean));
});
test('finalize cleanup on failed upscale and no fallback to original output',{skip:!python},async()=>{
 const original=source(768,432);
 const d=await mkdtemp(join(tmpdir(),'npc-final-test-'));const originalEnv=process.env.TMPDIR;
 try{
  process.env.TMPDIR=d;
  const reject=createFinalNpcAnimation(python,async()=>{throw Error('MODEL_FAILURE')});
  await assert.rejects(reject({frames:[original,original],width:768,height:432,presentation:'quarter',signal:new AbortController().signal}),/MODEL_FAILURE/);
  assert.deepEqual(await readdir(d),[]);
 }finally{if(originalEnv===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=originalEnv;await rm(d,{force:true,recursive:true});}
});
