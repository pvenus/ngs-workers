import {DatabaseSync} from 'node:sqlite';
import {constants} from 'node:fs';
import {access,mkdtemp,mkdir,writeFile,readFile,stat,rm,open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {retrySqliteBusy} from './sqlite-busy-retry.mjs';
import {assertDatabasePath,protectSchema,workflowTaskEligibleSql,workflowTaskRetrySetSql,markWorkflowTaskFailed} from './workflow-ready.mjs';
import {motionFbxType,motionFbxSchema,motionFbxKey,motionFbxInput,motionFbxRef,motionFbxId,maxFbxBytes,validateMotionFbx} from './motion-fbx-contract.mjs';

export const motionFbxPath='/v1/workflow/motion-preset-fbx';
export {motionFbxType};
export const motionFbxScope={workerType:'file',taskType:motionFbxType,taskKey:motionFbxKey,predecessorKey:null};
const blender='/Applications/Blender.app/Contents/MacOS/Blender',ffmpeg='/opt/homebrew/bin/ffmpeg';
const renderer=fileURLToPath(new URL('./motion-fbx-render.py',import.meta.url));
const directions=['n','ne','e','se','s','sw','w','nw'];
const maxClip=2*1024*1024;
const digest=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>Error(code);
const guidePath=join(homedir(),'Workspaces','Workers','data','motion-preset-guide','walk-unlit.blend');
const guideSha='38b5da003b6fe17ebc22679919c73ada1244e8ad0fc89dd25485cb99d6738f2f';
async function verifiedGuide(){
 const file=await open(guidePath,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const st=await file.stat();
  if(!st.isFile()||st.uid!==process.getuid()||st.mode&0o077||st.nlink!==1||st.size<1||st.size>2*1024*1024)
   throw fail('MOTION_FBX_GUIDE_INVALID');
  const bytes=await file.readFile();
  if(bytes.length!==st.size||digest(bytes)!==guideSha)throw fail('MOTION_FBX_GUIDE_CHANGED');
  return bytes;
 }finally{await file.close();}
}
export async function motionFbxRuntimeReady(){
 try{await Promise.all([access(blender,constants.X_OK),access(ffmpeg,constants.X_OK),access(renderer,constants.R_OK),verifiedGuide()]);return true;}
 catch{return false;}
}
async function renderMotion({bytes,signal}){
 const scratch=await mkdtemp(join(tmpdir(),'ngs-motion-fbx-'));
 try{
  const input=join(scratch,'motion.fbx'),output=join(scratch,'output'),guide=join(scratch,'walk-unlit.blend');
  await mkdir(output,{mode:0o700});
  let template;
  try{template=await verifiedGuide();}catch{throw fail('MOTION_FBX_GUIDE_UNAVAILABLE');}
  await Promise.all([writeFile(input,bytes,{mode:0o600,flag:'wx'}),
   writeFile(guide,template,{mode:0o600,flag:'wx'})]);
  try{await promisify(execFile)(blender,['-b','--factory-startup','--disable-autoexec','--python-exit-code','1',
   '--python',renderer,'--',input,output,guide],{signal,cwd:scratch,maxBuffer:4*1024*1024,
   env:{HOME:scratch,TMPDIR:scratch,PATH:'/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8'}});}
  catch(e){
   const error=String(e.stderr??'')+'\n'+String(e.stdout??'');
   const code=/MOTION_FBX_RENDER_ERROR:([A-Z0-9_]{1,80})/u.exec(error)?.[1];
   throw fail(code?'MOTION_FBX_RENDER_'+code:'MOTION_FBX_RENDER_FAILED');
  }
  const clips={};
  for(const d of directions){
   const path=join(output,d+'.mp4'),st=await stat(path);
   if(!st.isFile()||st.size<=12||st.size>maxClip)throw fail('MOTION_FBX_CLIP_SIZE_INVALID');
   const raw=await readFile(path);
   if(raw.length!==st.size||raw.toString('ascii',4,8)!=='ftyp')throw fail('MOTION_FBX_CLIP_INVALID');
   clips[d]={base64:raw.toString('base64'),sha256:digest(raw)};
  }
  return clips;
 }finally{await rm(scratch,{recursive:true,force:true});}
}

function claim(db,{taskId,officialRequestId}){
 const q=`SELECT r.payload,r.payload_sha256,r.registered_at,t.task_input,t.updated_at
  FROM workflow_runs r JOIN workflow_tasks t USING(official_request_id)
  WHERE r.official_request_id=? AND t.task_id=? AND r.project_id='binari' AND r.request_type=?
   AND r.schema_version=? AND r.state='planned' AND r.reason IS NULL
   AND t.worker_type='file' AND t.task_type=? AND t.task_key=? AND t.depends_on_task_id IS NULL
   AND t.result_ref IS NULL AND ${workflowTaskEligibleSql(db,'t')}`;
 db.exec('BEGIN IMMEDIATE');
 try{
  const row=db.prepare(q).get(officialRequestId,taskId,motionFbxType,motionFbxSchema,motionFbxType,motionFbxKey);
  if(!row){db.exec('COMMIT');return null;}
  const payload=JSON.parse(row.payload),input=motionFbxInput(payload);
  if(validateMotionFbx(payload)!==row.payload||digest(row.payload)!==row.payload_sha256||
   JSON.stringify(input)!==row.task_input||db.prepare('SELECT count(*) AS n FROM workflow_tasks WHERE official_request_id=?').get(officialRequestId).n!==1)
   throw fail('MOTION_FBX_CLAIM_BINDING');
  const stamp=Math.max(Date.now(),row.updated_at+1,row.registered_at);
  if(!Number.isSafeInteger(stamp)||stamp<1||stamp>=Number.MAX_SAFE_INTEGER||db.prepare(`UPDATE workflow_tasks
   SET status='running',updated_at=?,${workflowTaskRetrySetSql} WHERE task_id=? AND official_request_id=? AND updated_at=?`)
   .run(stamp,taskId,officialRequestId,row.updated_at).changes!==1)throw fail('MOTION_FBX_CLAIM_CHANGED');
  db.exec('COMMIT');
  return {input,claim:{taskId,officialRequestId,projectId:'binari',payloadSha256:row.payload_sha256,claimStamp:stamp}};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
export async function runMotionFbx({dbPath,officialRequestId,taskId,pds,signal,render=renderMotion}){
 if(!/^request\.official\.[a-f0-9]{64}$/u.test(officialRequestId)||taskId!==motionFbxId(officialRequestId))
  throw fail('MOTION_FBX_CLAIM_BINDING');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath);
 try{
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');protectSchema(db);
  const selected=await retrySqliteBusy(()=>claim(db,{taskId,officialRequestId}),taskId);
  if(!selected)return {state:'not_claimable',taskId};
  const state=()=>db.prepare('SELECT * FROM workflow_tasks WHERE task_id=? AND official_request_id=?').get(taskId,officialRequestId);
  const resultRef=motionFbxRef(selected.input);
  const completed=()=>state()?.status==='completed'&&state()?.result_ref===resultRef;
  const checkAck=ack=>{
   if(ack?.ok!==true||ack.resultRef!==resultRef||!completed())throw fail('MOTION_FBX_PUBLICATION_UNCONFIRMED');
   return {state:'completed',taskId,resultRef};
  };
  try{
   const response=await pds.readMotionFbx(selected.claim,signal);
   if(response?.ok===true)return checkAck(response);
   if(response?.presetExists===true)throw fail('MOTION_FBX_PRESET_EXISTS');
   if(typeof response?.fbxBase64!=='string'||response.fbxBase64.length>maxFbxBytes*4/3||
      response.fbxSha256!==selected.input.fbxSha256)throw fail('MOTION_FBX_SOURCE_UNAVAILABLE');
   const bytes=Buffer.from(response.fbxBase64,'base64');
   if(bytes.toString('base64')!==response.fbxBase64||digest(bytes)!==selected.input.fbxSha256)
    throw fail('MOTION_FBX_SOURCE_CHANGED');
   const clips=await render({bytes,signal});
   signal?.throwIfAborted();
   return checkAck(await pds.publishMotionFbx(selected.claim,clips,signal));
  }catch(error){
   if(completed())return {state:'completed',taskId,resultRef};
   // PDS owns publication; never race its reserved save after a lost HTTP response.
   if(state()?.save_started_at!=null)return {state:'requires_reconciliation',taskId,code:'MOTION_FBX_PUBLICATION_UNCONFIRMED'};
   const code=/^MOTION_FBX_[A-Z0-9_]+$/u.test(error?.message??'')?error.message:'MOTION_FBX_EXECUTION_FAILED';
   const terminal=/^MOTION_FBX_(?:PRESET_EXISTS|RENDER_FBX_(?:BINARY_REQUIRED|INPUT_SIZE|UNSUPPORTED_VERSION|INVALID_STRUCTURE|INVALID_PROPERTY|INVALID_ARRAY|TOO_COMPLEX|SINGLE_CLIP_REQUIRED|CLIP_TOO_LONG|CLIP_TIMING|ONE_ANIMATED_RIG_REQUIRED|RIG_BONE_LIMIT|MESH_LIMIT|INVALID_GEOMETRY|IMPORT_FAILED|HUMANOID_RIG_UNSUPPORTED|HUMANOID_BONE_AMBIGUOUS|GUIDE_OUT_OF_FRAME))$/u.test(code);
   await retrySqliteBusy(()=>terminal?db.prepare(`UPDATE workflow_tasks SET status='failed',retry_count=3,updated_at=?
    WHERE official_request_id=? AND task_id=? AND updated_at=? AND worker_type='file' AND status='running'
    AND result_ref IS NULL AND save_started_at IS NULL`).run(Math.max(Date.now(),selected.claim.claimStamp+1),officialRequestId,taskId,selected.claim.claimStamp):
    markWorkflowTaskFailed(db,{...selected.claim,workerType:'file'}),taskId);
   return {state:'failed',taskId,code};
  }
 }finally{db.close();}
}
