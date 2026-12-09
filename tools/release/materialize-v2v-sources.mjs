// Create independently editable base frames from a published 1024 atlas.
// Read-only by default. Apply accepts only the authenticated local Filex
// writer, explicit request IDs, and the hash of the still-published atlas.
import {open,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {cutSpritesheet,v2vSheetGeometry,pngSheetShape} from '../../workflow-production/postprocess/npc-spritesheet-layout.mjs';
import {constants} from 'node:fs';

const {values:v}=parseArgs({options:{
 root:{type:'string'},npc:{type:'string'},request:{type:'string',multiple:true},
 apply:{type:'boolean',default:false},origin:{type:'string'},'token-file':{type:'string'},
}});
const fail=code=>{throw Error(code);},id=/^request\.official\.[0-9a-f]{64}$/u,
 hash=b=>createHash('sha256').update(b).digest('hex'),
 directions=['n','ne','e','se','s','sw','w','nw'];
if(!v.root?.startsWith('/')||!(/^(?:npc|character)\.[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u.test(v.npc??''))||
   !v.request?.length||!v.request.every(key=>id.test(key))||v.request.length!==new Set(v.request).size)
 fail('EXACT_ARGUMENTS_REQUIRED');
let origin,token;
if(v.apply){
 if(!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/u.test(v.origin??'')||!v['token-file']?.startsWith('/'))fail('LOCAL_FILEX_WRITER_REQUIRED');
 origin=new URL(v.origin);
 const fp=await open(v['token-file'],constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const st=await fp.stat();
  if(!st.isFile()||st.nlink!==1||st.size<32||st.size>4096||(st.mode&0o077)!==0)fail('WRITER_TOKEN_FILE_INVALID');
  token=(await fp.readFile('utf8')).trim();
  if(!token||/\s/u.test(token))fail('WRITER_TOKEN_FILE_INVALID');
 }finally{await fp.close();}
}
const units=[];
for(const officialRequestId of v.request)for(const direction of directions){
 const stage=join(v.root,v.npc,'spritesheets',officialRequestId,direction,'quarter');
 let record;
 try{record=JSON.parse(await readFile(join(stage,'metadata.json'),'utf8'));}
 catch(error){if(error.code==='ENOENT'){console.log(JSON.stringify({officialRequestId,direction,state:'not-published'}));continue;}throw error;}
 const a=record.artifacts?.quarter,base=a?.sourceSheet,count=record.v2vFrameCount??16;
 if(record.npcId!==v.npc||record.officialRequestId!==officialRequestId||record.direction!==direction||
    typeof record.v2vItemId!=='string'||a?.sourceWidth!==2048||a.sourceHeight!==2048||base?.width!==1024||base?.height!==1024||
    ![9,12,16].includes(count))fail('NOT_A_PAIRED_SPRITESHEET');
 const source=await readFile(join(stage,'source-sheet.png'));
 const sourceSha256=hash(source), geometry=v2vSheetGeometry(1024,count);
 const {width,height}=pngSheetShape(source);
 if(sourceSha256!==base.sha256||source.length!==base.bytes||width!==1024||height!==1024||
    geometry.columns!==a.columns||geometry.rows!==a.rows)fail('SOURCE_ATLAS_PIN_MISMATCH');
 const frames=await cutSpritesheet(source,{geometry});
 if(frames.length!==count)fail('SOURCE_FRAME_COUNT_MISMATCH');
 units.push({officialRequestId,direction,sourceSha256,frames:frames.map(bytes=>({
   sha256:hash(bytes),bytes:bytes.length,base64:bytes.toString('base64')
 }))});
}
for(const unit of units){
 if(v.apply){
  const response=await fetch(new URL('/v1/scopes/npc/workflow/npc-spritesheet/materialize-source',origin),{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(30_000),
   headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'},
   body:JSON.stringify({npcId:v.npc,...unit})
  });
  if(!response.ok)fail('FILEX_REFUSED_'+response.status);
  const proof=await response.json();
  if(proof.officialRequestId!==unit.officialRequestId||proof.direction!==unit.direction||
     proof.sourceSha256!==unit.sourceSha256||proof.variant!=='source')fail('FILEX_RECEIPT_MISMATCH');
 }
 console.log(JSON.stringify({officialRequestId:unit.officialRequestId,direction:unit.direction,
   frameCount:unit.frames.length,state:v.apply?'verified':'ready'}));
}
