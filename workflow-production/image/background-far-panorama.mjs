import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {backgroundPngShape,backgroundQhdGeometry,isBackgroundQhd} from './background-qhd.mjs';
const execute=promisify(execFile);
const strip=Object.freeze({width:backgroundQhdGeometry.width,height:backgroundQhdGeometry.height*2/3});
export const farPanoramas=Object.freeze({
 sky:Object.freeze({...strip,top:0}),
 'distant-scenery':Object.freeze({...strip,top:270}),
 'near-backdrop':Object.freeze({...strip,top:backgroundQhdGeometry.height-strip.height}),
});

// Normalize the provider's centered safe frame to the authored strip first.
// Place the strip in the visible transition band of the common QHD canvas.
export async function registerFarPanorama(source,role,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const profile=farPanoramas[role];
 const {width,height}=backgroundPngShape(source);
 const transparent=role!=='sky';
 if(!profile||width>4096||height>4096||width*height>8388608||width<1||height<1||transparent&&source[25]!==6)
  throw Error('BACKGROUND_FAR_PANORAMA_INPUT_INVALID');
 const gcd=(a,b)=>b?gcd(b,a%b):a;
 const unit=gcd(profile.width,profile.height),unitW=profile.width/unit,unitH=profile.height/unit;
 const units=Math.min(Math.floor(width/unitW),Math.floor(height/unitH));
 const innerW=units*unitW,innerH=units*unitH;
 if(innerH<64||innerW<128)throw Error('BACKGROUND_FAR_PANORAMA_CROP_INVALID');
 const x=Math.floor((width-innerW)/2),y=Math.floor((height-innerH)/2);
 const dir=await mkdtemp(join(tmpdir(),'ngs-far-panorama-'));
 try{
  const input=join(dir,'input.png'),strip=join(dir,'strip.png'),reg=join(dir,'canvas.png');
  const format=transparent?'rgba':'rgb24';
  await writeFile(input,source,{flag:'wx',mode:0o600});
  const media=(file,filter,pix,output)=>execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',file,'-frames:v','1','-vf',filter,
   '-pix_fmt',pix,'-threads','1','-compression_level','8',output],{signal,timeout:60000,maxBuffer:65536});
  if(source[25]===6){
   const {stdout:alpha}=await execute(ffmpeg,['-nostdin','-v','error','-threads','1','-i',input,
    '-frames:v','1','-vf','crop='+[innerW,innerH,x,y].join(':')+':exact=1,alphaextract',
    '-pix_fmt','gray','-threads','1','-f','rawvideo','pipe:1'],{signal,timeout:30000,encoding:'buffer',maxBuffer:innerW*innerH+4096});
   if(alpha.length!==innerW*innerH||(transparent?(!alpha.includes(0)||!alpha.some(v=>v>0)):alpha.some(v=>v!==255)))
    throw Error('BACKGROUND_FAR_PANORAMA_ALPHA_INVALID');
  }
  await media(input,'crop='+[innerW,innerH,x,y].join(':')+':exact=1,scale='+profile.width+':'+profile.height+
   ':flags=lanczos,format='+format+',setsar=1',format,strip);
  const target=backgroundQhdGeometry;
  const h=profile.height;
  const pad='pad='+[target.width,target.height,0,profile.top].join(':');
  let filter='format='+format+','+pad;
  filter+=transparent?':color=black@0':',fillborders=bottom='+(target.height-h)+':mode=smear';
  await media(strip,filter,format,reg);
  const result=await readFile(reg),shape=backgroundPngShape(result);
  if(!isBackgroundQhd(shape.width,shape.height)||result[25]!== (transparent?6:2))
   throw Error('BACKGROUND_FAR_PANORAMA_OUTPUT_INVALID');
  return result;
 }finally{await rm(dir,{recursive:true,force:true});}
}
