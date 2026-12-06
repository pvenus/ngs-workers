import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {lstat,realpath,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
const execute=promisify(execFile);
const PDS='http://127.0.0.1:8030/v1/background-layers/adaptive-workflow/';
const schema='workflow.background-layer-decompose.v1';
const sha=x=>createHash('sha256').update(x).digest('hex');
const samPin='6d1aa6f30de5c92224f8172114de081d104bbd23dd9dc5c58996f0cad5dc4d38';
const maxImg=16*1024*1024,maxPackage=48*1024*1024;
const expect=(v)=>{if(!v)throw Error('BACKGROUND_ADAPTIVE_RUNTIME_PORT_INVALID');};
function encode(x){const o={...x};if(Buffer.isBuffer(o.bytes)){o.base64=o.bytes.toString('base64');delete o.bytes;}return o;}
function decode(o){
 if(!o)return o;
 expect(typeof o.base64==='string'&&o.base64.length<=4*Math.ceil(maxImg/3));
 const bytes=Buffer.from(o.base64,'base64');expect(bytes.length<=maxImg&&sha(bytes)===o.sha256);
 const {base64:_,...rest}=o;return {...rest,bytes};
}
async function call(op,payload,signal,transport){
 const deadline=AbortSignal.timeout(op==='publish'?150_000:8000);
 const r=await transport(PDS+op,{method:payload?'POST':'GET',...(payload?{headers:{'Content-Type':'application/json'},
  body:JSON.stringify(payload)}:{}),redirect:'error',signal:signal?AbortSignal.any([signal,deadline]):deadline});
 if(r.status===404&&op==='reconcile')return null;
 expect(r.ok&&/^application\/json(?:;|$)/i.test(r.headers.get('content-type')??''));
 let size=0;const chunks=[];
 for await(const part of r.body){
  size+=part.length;expect(size<=(op==='read'?2*(4*Math.ceil(maxImg/3))+256*1024:256*1024));
  chunks.push(part);
 }
 return JSON.parse(Buffer.concat(chunks,size).toString());
}
export function adaptiveBackgroundPorts({transport=fetch}={}){
 return {async ready(signal){try{const r=await call('readiness',null,signal,transport);return r?.capability===schema&&r.enabled===true;}catch{return false;}},
  async read(claim,signal){const r=await call('read',{claim},signal,transport);if(r?.source)r.source=decode(r.source);if(r?.pinned)r.pinned=decode(r.pinned);return r;},
  stage:(claim,artifact,signal)=>call('publish',{claim,artifact:encode(artifact)},signal,transport),
  reconcile:(claim,signal)=>call('reconcile',{claim},signal,transport)};
}
export function configureAdaptiveSeparation({
 runtime=join(homedir(),'Workspaces','Workers','runtime','frame-alpha'),
 checkpoint=process.env.WORKFLOW_ADAPTIVE_SAM_CHECKPOINT??join(runtime,'models','models--facebook--sam2.1-hiera-small','blobs',samPin)
}={}){
 if(!checkpoint||!isAbsolute(checkpoint)||!checkpoint.startsWith(runtime+'/models/'))return null;
 let checked;
 const ready=()=>checked??=(async()=>{
  try{
   const pin=await lstat(checkpoint);
   await lstat(join(runtime,'.venv','bin','python'));
   return pin.isFile()&&await realpath(checkpoint)===checkpoint&&sha(await readFile(checkpoint))===samPin;
  }catch{return false;}
 })();
 const separate=async (claim,input,{signal}={})=>{
  expect(await ready());
  const exe=join(runtime,'.venv','bin','python');
  expect((await lstat(checkpoint)).isFile()&&await realpath(checkpoint)===checkpoint&&isAbsolute(exe));
  const dir=await mkdtemp(join(tmpdir(),'ngs-adaptive-separate-'));
  try{
   const png=join(dir,'original.png'),p=join(dir,'plan.json'),ref=join(dir,'pin.json'),out=join(dir,'out');
   await writeFile(png,input.source.bytes,{flag:'wx',mode:0o600});
   await writeFile(p,JSON.stringify(input.plan.plan),{flag:'wx',mode:0o600});
   await writeFile(ref,JSON.stringify({sha256:input.source.sha256}),{flag:'wx',mode:0o600});
   await execute(exe,[fileURLToPath(new URL('./adaptive_background_separate.py',import.meta.url)),png,p,out,runtime,checkpoint,'--reference-json',ref],
    {signal,timeout:120_000,maxBuffer:256*1024});
   const manifest=JSON.parse(await readFile(join(out,'result.json'),'utf8'));
   expect(manifest.qa?.mismatchedPixels===0&&manifest.assets?.[0]?.sha256===input.source.sha256&&manifest.assets.length<=27);
   const files=Object.create(null);let bytes=0;
   for(const a of manifest.assets.slice(1)){
    if(a.sha256===input.source.sha256||Object.hasOwn(files,a.sha256))continue;
    expect(/^[a-f0-9]{64}$/u.test(a.sha256)&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=maxImg);
    const raw=await readFile(join(out,a.sha256+'.png'));
    bytes+=raw.length;expect(bytes<=maxPackage&&raw.length===a.bytes&&sha(raw)===a.sha256);
    files[a.sha256]=raw.toString('base64');
   }
   return {requestId:claim.requestId,stage:claim.stage,sourceSha256:input.source.sha256,manifest,files};
  }finally{await rm(dir,{recursive:true,force:true});}
 };
 return Object.assign(separate,{ready});
}
