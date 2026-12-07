import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {backgroundPngShape,isBackgroundQhd} from './background-qhd.mjs';
import {backgroundPropSheetCuts} from './background-prop-sheet-cuts.mjs';
const run=promisify(execFile);
export async function prepareBackgroundPropSheet(raw,{signal,ffmpeg='/opt/homebrew/bin/ffmpeg'}={}){
 const {width,height}=backgroundPngShape(raw);
 if(raw[25]!==6||width>2560||height>1440)throw Error('BACKGROUND_PROP_SHEET_SHAPE_INVALID');
 const dir=await mkdtemp(join(tmpdir(),'ngs-prop-sheet-'));
 try{
  const file=join(dir,'source.png');
  await writeFile(file,raw,{mode:0o600,flag:'wx'});
  const shared=['-nostdin','-v','error','-i',file,'-frames:v','1','-threads','1'];
  const {stdout:alpha}=await run(ffmpeg,[...shared,'-vf','alphaextract','-pix_fmt','gray','-f','rawvideo','pipe:1'],
   {signal,encoding:'buffer',timeout:30000,maxBuffer:width*height+4096});
  backgroundPropSheetCuts(width,height,alpha);
  if(isBackgroundQhd(width,height))return raw;
  // Published layer storage is QHD. Transparent padding preserves every pixel
  // and the sprite scale; there is no resampling or color correction.
  const output=join(dir,'sheet.png');
  await run(ffmpeg,[...shared,'-vf','pad=2560:1440:0:0:color=black@0','-pix_fmt','rgba',output],{signal,timeout:30000});
  const png=await readFile(output),shape=backgroundPngShape(png);
  if(!isBackgroundQhd(shape.width,shape.height)||png[25]!==6)throw Error('BACKGROUND_PROP_SHEET_SHAPE_INVALID');
  return png;
 }finally{await rm(dir,{recursive:true,force:true});}
}
