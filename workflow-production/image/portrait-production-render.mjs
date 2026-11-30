import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {dimensions} from './portrait-production-runner.mjs';
const exec=promisify(execFile);
const ffmpeg='/opt/homebrew/bin/ffmpeg';
async function fit(bytes,width,height,signal,flags='neighbor'){
 const [w,h]=dimensions(bytes);if(w===width&&h===height)return bytes;
 const dir=await mkdtemp(join(tmpdir(),'ngs-pixel-canvas-'));
 try{
  const input=join(dir,'candidate.png'),output=join(dir,'fit.png');
  await writeFile(input,bytes,{mode:0o600});
  await exec(ffmpeg,['-v','error','-threads','1','-i',input,'-vf',
   `format=rgba,scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=${flags},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1`,
   '-frames:v','1','-threads','1','-pix_fmt','rgba',output],{signal,timeout:20000,maxBuffer:16384});
  return await readFile(output);
 }finally{await rm(dir,{recursive:true,force:true});}
}
export function productionImageRenderer(render){
 return async (b,_raw,oid,signal)=>{
  const raw=b.stage==='original';
  const input={character:b.character,artDirection:raw&&b.repair?'The attached portrait is the other-view pose reference only. Use the requested viewpoint, not the attached facing or a mirror. Keep the same identity, costume, items and framing. Apply only the written pose correction.':raw?'Keep the exact original identity, pose, palette and framing. Do not redesign the character.':
   `At the exact ${b.width} × ${b.height} logical pixel canvas, preserve the supplied transparent pose and framing. Use hand-placed SD pixel art, coherent clusters, crisp edges, and no blur.`,
   poseDirection:raw&&b.repair?b.repair.requirements:raw?'Rotate the view of the exact new source portrait.':'Use the exact viewpoint and silhouette of the supplied quarter-size image. Do not change direction, pose, or equipment.',
   imageStyle:raw?(b.repair?'direction-repair.v1':'original-eight-way.v1'):'production-pixel.v1',posePreset:b.sourceId??('named-'+b.key),
   direction:b.direction,generationId:oid,reference:b.reference};
  const png=await render(input,{signal});
  return raw&&!b.sourceId?png:fit(png,b.width,b.height,signal,raw?'lanczos':'neighbor');
 };
}
