import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
const execute=promisify(execFile);
import {backgroundPngShape,isBackgroundQhd} from './background-qhd.mjs';
// A vision layer may change RGB, but may not move its source silhouette.
// Reject an out-of-register candidate before applying the original edge alpha.
export async function lockVisionLayerAlpha(source,rendered,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width,height}=backgroundPngShape(source),shape=backgroundPngShape(rendered);
 if(!isBackgroundQhd(width,height)||shape.width!==width||shape.height!==height||source[25]!==6||rendered[25]!==6)
  throw Error('BACKGROUND_VISION_LAYER_ALPHA_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'ngs-vision-layer-alpha-'));
 try{
  const reference=join(dir,'reference.png'),candidate=join(dir,'candidate.png'),output=join(dir,'output.png');
  await Promise.all([writeFile(reference,source,{flag:'wx',mode:0o600}),writeFile(candidate,rendered,{flag:'wx',mode:0o600})]);
  const extract=async file=>(await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',file,'-frames:v','1','-vf','alphaextract',
    '-pix_fmt','gray','-threads','1','-f','rawvideo','pipe:1'],{signal,timeout:30000,encoding:'buffer',maxBuffer:width*height+4096})).stdout;
  const [a,b]=await Promise.all([extract(reference),extract(candidate)]);
  if(a.length!==width*height||b.length!==a.length)throw Error('BACKGROUND_VISION_LAYER_ALPHA_INVALID');
  let intersection=0,union=0;
  for(let i=0;i<a.length;i++){intersection+=Math.min(a[i],b[i]);union+=Math.max(a[i],b[i]);}
  if(!union||intersection/union<.85)throw Error('BACKGROUND_VISION_LAYER_SILHOUETTE_MISMATCH');
  if(a.equals(b))return rendered;
  await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',candidate,'-threads','1','-i',reference,
   '-filter_complex_threads','1','-filter_complex','[1:v]alphaextract[a];[0:v]format=rgb24[rgb];[rgb][a]alphamerge',
   '-frames:v','1','-pix_fmt','rgba','-compression_level','8','-threads','1',output],{signal,timeout:30000,maxBuffer:65536});
  const raw=await readFile(output);
  backgroundPngShape(raw);
  return raw;
 }finally{await rm(dir,{recursive:true,force:true});}
}
