import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {backgroundPngShape,isBackgroundQhd} from './background-qhd.mjs';
const execute=promisify(execFile);

// Authored panoramic layer profiles keep native sample density. Crop only;
// never stretch or rescale. The renderer reserves the cut-away margins.
export const layerRatios=Object.freeze({'2:1':2,'3:1':3,'4:1':4});
export const isNativeFarCanvas=(w,h)=>Number.isSafeInteger(w)&&Number.isSafeInteger(h)&&w>=128&&w<=4096&&h>=64&&h<=2160&&w>=h&&w*h<=8388608;
export function isLayerCanvas(width,height,ratio){
 return ratio?Object.hasOwn(layerRatios,ratio)&&width>=128&&width<=4096&&height>=64&&height<=2160&&width===layerRatios[ratio]*height:isBackgroundQhd(width,height);
}
export async function cropLayerAspect(source,{ratio,anchor='center',preserveAlpha=false,signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width,height}=backgroundPngShape(source);
 if(!Object.hasOwn(layerRatios,ratio)||!['center','bottom'].includes(anchor)||width>4096||height>4096||width*height>8388608||
  preserveAlpha&&source[25]!==6)throw Error('BACKGROUND_LAYER_ASPECT_INPUT_INVALID');
 if(isLayerCanvas(width,height,ratio))return source;
 const n=layerRatios[ratio],innerH=Math.min(height,Math.floor(width/n)),innerW=innerH*n;
 if(!isLayerCanvas(innerW,innerH,ratio))throw Error('BACKGROUND_LAYER_ASPECT_CROP_INVALID');
 const x=Math.floor((width-innerW)/2),y=anchor==='bottom'?height-innerH:Math.floor((height-innerH)/2);
 const dir=await mkdtemp(join(tmpdir(),'ngs-layer-aspect-'));
 try{
  const input=join(dir,'input.png'),output=join(dir,'output.png');
  await writeFile(input,source,{flag:'wx',mode:0o600});
  await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',input,'-frames:v','1',
   '-vf','crop='+[innerW,innerH,x,y].join(':')+':exact=1,setsar=1',
   '-pix_fmt',source[25]===6?'rgba':'rgb24','-threads','1',output],{signal,timeout:60000,maxBuffer:65536});
  const result=await readFile(output),shape=backgroundPngShape(result);
  if(!isLayerCanvas(shape.width,shape.height,ratio))throw Error('BACKGROUND_LAYER_ASPECT_OUTPUT_INVALID');
  return result;
 }finally{await rm(dir,{recursive:true,force:true});}
}
