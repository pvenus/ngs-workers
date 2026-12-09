import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {png} from '../animation/i2v-worker.mjs';
import {WAN_I2V_FPS} from '../animation/i2v-wan-graph.mjs';

export const atlasMaxBytes=64*1024*1024;
const exec=promisify(execFile);
export function propAtlasShape(bytes,width,height,{rgba=true}={}){
 const shape=png(bytes,atlasMaxBytes,{rgb:!rgba,largeBackground:true});
 if(shape.width!==width||shape.height!==height||rgba&&bytes[25]!==6)throw Error('BACKGROUND_PROP_ATLAS_SHAPE_INVALID');
 return shape;
}

export function createBackgroundPropAtlasRenderer(upscale,{ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 return async (raw,{signal})=>{
  propAtlasShape(raw,2560,1440);
  const dir=await mkdtemp(join(tmpdir(),'ngs-bg-prop-atlas-'));
  const source=join(dir,'source.png'),rgb=join(dir,'rgb.png'),restored=join(dir,'restored.png'),output=join(dir,'output.png');
  const args={signal,maxBuffer:16000};
  const ff=(opts)=>exec(ffmpeg,['-nostdin','-v','error','-filter_threads','1','-filter_complex_threads','1',...opts,'-threads','1','-frames:v','1',output],args);
  try{
   await writeFile(source,raw,{mode:0o600});
   await exec(ffmpeg,['-nostdin','-v','error','-i',source,'-frames:v','1','-threads','1','-pix_fmt','rgb24',rgb],args);
   const model=join(dir,'model');await mkdir(model,{mode:0o700});
   const result=await upscale({dir:model,output:{width:2560,height:1440,fps:WAN_I2V_FPS,frames:[await readFile(rgb)]},profile:'background-prop-atlas',signal});
   if(result?.frames?.length!==1||result.width!==5120||result.height!==2880)throw Error('BACKGROUND_PROP_ATLAS_MODEL_OUTPUT_INVALID');
   propAtlasShape(result.frames[0],5120,2880,{rgba:false});
   await writeFile(restored,result.frames[0],{mode:0o600});
   // Nearest alpha exactly doubles source mask and component bounds; AI RGB does not decide placements.
   await ff(['-i',restored,'-i',source,'-filter_complex','[1:v]alphaextract,scale=w=5120:h=2880:flags=neighbor[a];[0:v][a]alphamerge,format=rgba']);
   const rgba=await readFile(output);propAtlasShape(rgba,5120,2880);return rgba;
  }finally{await rm(dir,{recursive:true,force:true});}
 };
}
