import {readFile,access,mkdtemp,writeFile,rm} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {createBackgroundPixelRenderer} from '../postprocess/background-pixel-worker.mjs';
import {createHash} from 'node:crypto';
import {backgroundPngShape,resizeBackgroundQhd} from './background-qhd.mjs';
const run=promisify(execFile);
test('deployed worker copies share exact QHD rules',async()=>{
 const folder=new URL('../',import.meta.url);
 const paths=['shared','image','animation','postprocess'].map(part=>new URL(part+'/background-qhd.mjs',folder));
 const copies=await Promise.all(paths.map(p=>readFile(p,'utf8')));
 assert.ok(copies.every(bytes=>bytes===copies[0]));
});
test('QHD resizer keeps 16:9, does not crop/stretch nonmatching input, and is deterministic',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{await access(ffmpeg);}catch{return t.skip('local FFmpeg binding unavailable');}
 const source=async size=>(await run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','testsrc=size='+size+':rate=1',
  '-frames:v','1','-pix_fmt','rgb24','-threads','1','-f','image2pipe','-vcodec','png','pipe:1'],{encoding:'buffer',maxBuffer:2*1024*1024})).stdout;
 const input=await source('512x288');
 const a=await resizeBackgroundQhd(input),b=await resizeBackgroundQhd(input),p=await resizeBackgroundQhd(input,{pixel:true});
 assert.deepEqual(backgroundPngShape(a),{width:2560,height:1440});
 assert.deepEqual(a,b);
 assert.notDeepEqual(a,p);
 const rounded=await source('1672x941');
 await assert.rejects(resizeBackgroundQhd(rounded),/BACKGROUND_QHD_SOURCE_NOT_16_BY_9/);
 const corrected=await resizeBackgroundQhd(rounded,{providerRounding:true});
 assert.deepEqual(backgroundPngShape(corrected),{width:2560,height:1440});
 const dir=await mkdtemp(join(tmpdir(),'ngs-qhd-rounding-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'exact.png');await writeFile(file,corrected);
 const output=(await run(ffmpeg,['-nostdin','-v','error','-i',file,
  '-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:12*1024*1024})).stdout;
 const row=2560*3;
 for(const y of [0,250,1439])assert.deepEqual(output.subarray((y+1)*row-3,(y+1)*row),output.subarray((y+1)*row-6,(y+1)*row-3));
 const wrong=await source('768x512');
 await assert.rejects(resizeBackgroundQhd(wrong,{providerRounding:true}),/BACKGROUND_QHD_SOURCE_NOT_16_BY_9/);
 await assert.rejects(resizeBackgroundQhd(wrong),/BACKGROUND_QHD_SOURCE_NOT_16_BY_9/);
});

test('background postprocessor alone fits the raw draft and pins its original digest',async t=>{
 const python=process.env.PIXEL_FIXTURE_PYTHON;
 if(!python)return t.skip('Pillow binding unavailable');
 const dir=await mkdtemp(join(tmpdir(),'ngs-raw-bg-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const configPath=join(dir,'profile.json');await writeFile(configPath,JSON.stringify({FRAME_ALPHA_PYTHON:python}));
 const output=(await run(python,['-c','from PIL import Image;import sys;im=Image.new("RGB",(512,288),(18,40,65));im.paste((80,34,45),(31,20,400,200));im.save(sys.stdout.buffer,format="PNG")'],{encoding:'buffer'})).stdout;
 const digest=createHash('sha256').update(output).digest('hex');
 const renderer=await createBackgroundPixelRenderer({configPath});
 const result=await renderer(output,digest,undefined,{normalize:true});
 assert.deepEqual(backgroundPngShape(result),{width:2560,height:1440});
 assert.ok(result.includes(Buffer.from('BackgroundPixelSourceSHA256\0'+digest)));
});
