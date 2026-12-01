import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile,access} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const entry=fileURLToPath(new URL('./postprocess-pixel.py',import.meta.url));
export async function createProductionPostRenderer(configPath){
 const cfg=JSON.parse(await readFile(configPath,'utf8')),py=cfg.FRAME_ALPHA_PYTHON;
 if(typeof py!=='string'||!isAbsolute(py))throw Error('PORTRAIT_PRODUCTION_RUNTIME');
 await Promise.all([access(py),access(entry)]);
 return async (b,raw,_oid,signal)=>{
  const dir=await mkdtemp(join(tmpdir(),'ngs-portrait-quarter-'));
  try{
   await writeFile(join(dir,'source.png'),raw,{mode:0o600});
   try{await exec(py,['-I','-B',entry,dir,'portrait-'+b.stage,String(b.width),String(b.height)],{signal,timeout:90000,maxBuffer:16384});}
   catch(error){
    const code=typeof error?.stderr==='string'&&/ValueError: (PORTRAIT_PRODUCTION_SPRITE_[A-Z_]+)\s*$/u.exec(error.stderr)?.[1];
    if(code)throw Error(code);throw error;
   }
   return await readFile(join(dir,'pixel.png'));
  }finally{await rm(dir,{recursive:true,force:true});}
 };
}
