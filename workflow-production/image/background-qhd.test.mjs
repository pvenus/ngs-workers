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

test('layer lane keeps QHD transparency without changing the existing opaque lane',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{await access(ffmpeg);}catch{return t.skip('local FFmpeg binding unavailable');}
 const w=64,h=36;
 const frame=Buffer.alloc(w*h*4);
 for(let y=0;y<h;y++)for(let x=w/2;x<w;x++){
  const i=(w*y+x)*4;
  frame[i]=100;frame[i+1]=60;frame[i+2]=40;frame[i+3]=255;
 }
 const dir=await mkdtemp(join(tmpdir(),'ngs-layer-alpha-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const rgba=join(dir,'source.rgba'),png=join(dir,'source.png'),qhd=join(dir,'qhd.png');
 await writeFile(rgba,frame);
 await run(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pix_fmt','rgba','-video_size',w+'x'+h,'-i',rgba,'-frames:v','1','-threads','1',png]);
 const input=await readFile(png);
 await assert.rejects(resizeBackgroundQhd(input),/BACKGROUND_QHD_SOURCE_NOT_OPAQUE/);
 const out=await resizeBackgroundQhd(input,{preserveAlpha:true});
 assert.equal(out[25],6);
 assert.deepEqual(backgroundPngShape(out),{width:2560,height:1440});
 await writeFile(qhd,out);
 const {stdout:alpha}=await run(ffmpeg,['-nostdin','-v','error','-i',qhd,'-frames:v','1','-vf','alphaextract','-pix_fmt','gray','-f','rawvideo','pipe:1'],
   {encoding:'buffer',maxBuffer:2560*1440+4096});
 assert.equal(alpha.length,2560*1440);
 assert.equal(alpha[720*2560+500],0);
 assert.equal(alpha[720*2560+2000],255);
 assert.ok(alpha.indexOf(255,720*2560)>720*2560+1260);
});

test('authored layer aspect uses crop only, retains native density and supports an edge anchor',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{await access(ffmpeg);}catch{return t.skip('local FFmpeg binding unavailable');}
 const {cropLayerAspect}=await import('./background-layer-aspect.mjs');
 const png=(await run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','testsrc=size=640x360:rate=1',
  '-frames:v','1','-pix_fmt','rgb24','-threads','1','-f','image2pipe','-vcodec','png','pipe:1'],{encoding:'buffer'})).stdout;
 const far=await cropLayerAspect(png,{ratio:'2:1'});
 const near=await cropLayerAspect(png,{ratio:'3:1',anchor:'bottom'});
 assert.deepEqual(backgroundPngShape(far),{width:640,height:320});
 assert.deepEqual(backgroundPngShape(near),{width:639,height:213});
 assert.strictEqual(await cropLayerAspect(near,{ratio:'3:1'}),near);
 assert.notDeepEqual(await cropLayerAspect(png,{ratio:'3:1'}),near);
});

test('vision layer keeps original edge alpha and rejects a shifted silhouette',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{await access(ffmpeg);}catch{return t.skip('local FFmpeg unavailable');}
 const {lockVisionLayerAlpha}=await import('./background-vision-layer-alpha.mjs');
 const get=async (alpha,r=45)=>(await run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=black:s=2560x1440',
  '-vf',`format=rgba,geq=r=${r}:g=40:b=35:a='${alpha}'`,'-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'],
  {encoding:'buffer',maxBuffer:2*1024*1024})).stdout;
 const source=await get('255*lt(X,1280)'),candidate=await get('255*lt(X,1260)',55);
 const result=await lockVisionLayerAlpha(source,candidate,{ffmpeg});
 assert.notDeepEqual(result,source);
 assert.notDeepEqual(result,candidate);
 const expected=await get('255*lt(X,1280)',55);
 // Encoding varies; decode through a temporary file and compare both RGBA planes.
 const dir=await mkdtemp(join(tmpdir(),'ngs-vision-alpha-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const rgba=async (name,buf)=>{
  const file=join(dir,name);await writeFile(file,buf);
  return (await run(ffmpeg,['-nostdin','-v','error','-i',file,'-frames:v','1','-pix_fmt','rgba',
   '-threads','1','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:17*1024*1024})).stdout;
 };
 const pixels=await rgba('result.png',result),want=await rgba('want.png',expected);
 assert.deepEqual(pixels,want);
 await assert.rejects(lockVisionLayerAlpha(source,await get('255*gte(X,1280)'),{ffmpeg}),/SILHOUETTE_MISMATCH/);
});
