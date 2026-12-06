import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import {farPanoramas,registerFarPanorama} from './background-far-panorama.mjs';
import {backgroundPngShape} from './background-qhd.mjs';

test('authored far profiles register without stretching across clear QHD margins',async t=>{
 const ffmpeg='/opt/homebrew/bin/ffmpeg';
 try{await access(ffmpeg);}catch{t.skip('Panorama fixture requires ffmpeg');return;}
 const dir=await mkdtemp(join(tmpdir(),'background-far-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const [role,profile] of Object.entries(farPanoramas)){
  const sky=role==='sky',depth=sky?3:4;
  assert.equal(profile.width,2560);
  assert.equal(profile.height,960);
  assert.ok(profile.top+profile.height<=1440);
  // A taller provider frame exercises the centered safe-frame crop.
  const w=1280,h=512,source=Buffer.alloc(w*h*depth);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const p=(y*w+x)*depth;
   source[p]=74;source[p+1]=96;source[p+2]=125;
   if(!sky)source[p+3]=x>=128&&x<1152?255:0;
  }
  const path=join(dir,role+'.png'),canvas=join(dir,role+'-canvas.png');
  execFileSync(ffmpeg,['-nostdin','-v','error','-f','rawvideo','-pix_fmt',sky?'rgb24':'rgba','-s',w+'x'+h,'-i','pipe:0','-frames:v','1','-threads','1',path],{input:source});
  const result=await registerFarPanorama(await readFile(path),role,{ffmpeg});
  assert.deepEqual(backgroundPngShape(result),{width:2560,height:1440});
  assert.equal(result[25],sky?2:6);
  await writeFile(canvas,result);
  const alpha=execFileSync(ffmpeg,['-nostdin','-v','error','-i',canvas,'-vf','format=rgba,alphaextract','-frames:v','1','-threads','1','-f','rawvideo','pipe:1'],
   {maxBuffer:4*1024*1024});
  const pixel=y=>alpha[y*2560+1280];
  if(sky)assert.ok(alpha.every(a=>a===255));
  else{
   assert.equal(pixel(profile.top-1),0);
   assert.equal(pixel(profile.top+10),255);
   assert.equal(pixel(profile.top+profile.height-1),255);
   assert.equal(alpha[(profile.top+10)*2560],0);
   if(profile.top+profile.height<1440)assert.equal(pixel(profile.top+profile.height),0);
  }
 }
});
